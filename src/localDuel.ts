import { AttackCooldowns } from './attackCooldowns';
import type { LocalDuelController } from './interfaces/localDuelController';
import type { AttackController } from './interfaces/attackController';
import type { CallbacksHandler } from './interfaces/callbacksHandler';
import type { EntityManager } from './interfaces/entityManager';
import type { GameConfig } from './interfaces/gameConfig';
import type { MovementController } from './interfaces/movementController';
import type { StateManager } from './interfaces/stateManager';
import type { Time } from './interfaces/time';
import type { Entity } from './interfaces/entity';
import type { AttackEntity, Position, Vector2D } from './interfaces/messageInterfaces';
import { AttackTypeValue } from './interfaces/messageInterfaces';
import {
  createMeleeAttack,
  createProjectileAttack,
  createSpecialAttack,
  getAttackPosition,
  getWeaponPivot,
} from './localAttackFactory';
import {
  boundedPosition,
  distanceSquaredToHitbox,
  meleeSwingReachesHitbox,
  resolveCollisions,
  calculateExplosionPosition,
} from './localCombatGeometry';
import { clamp, TAU } from './mathUtils';

const ATTACK_COOLDOWN_MULTIPLIER = 4;
const BOT_ID = 'player_local_bot';
const AIM_TOLERANCE_RADIANS = 0.08;
const MOVEMENT_LOOKAHEAD_SECONDS = 0.25;
const THREAT_CLEARANCE_MARGIN = 50;
const THREAT_PENALTY_PER_DISTANCE_UNIT = 20;
const PROJECTILE_LOOKAHEAD_SECONDS = 0.5;
const PROJECTILE_TIME_SAMPLES = 8;
const MOVEMENT_DIRECTION_COUNT = 8;

const DIRECTIONS: Vector2D[] = [
  { x: 0, y: 0 },
  ...Array.from({ length: MOVEMENT_DIRECTION_COUNT }, (_, index) => {
    const angle = (index * TAU) / MOVEMENT_DIRECTION_COUNT;
    return { x: Math.cos(angle), y: Math.sin(angle) };
  }),
];

export class LocalDuel implements LocalDuelController {
  private readonly gameConfig: GameConfig;
  private readonly entityManager: EntityManager;
  private readonly gameStateManager: StateManager;
  private readonly attackController: AttackController;
  private readonly movementController: MovementController;
  private readonly time: Time;
  private readonly callbacks: CallbacksHandler;
  private readonly cooldowns: AttackCooldowns;

  constructor(
    gameConfig: GameConfig,
    entityManager: EntityManager,
    gameStateManager: StateManager,
    attackController: AttackController,
    movementController: MovementController,
    time: Time,
    callbacks: CallbacksHandler,
  ) {
    this.gameConfig = gameConfig;
    this.cooldowns = new AttackCooldowns(gameConfig, ATTACK_COOLDOWN_MULTIPLIER);
    this.entityManager = entityManager;
    this.gameStateManager = gameStateManager;
    this.attackController = attackController;
    this.movementController = movementController;
    this.time = time;
    this.callbacks = callbacks;
  }

  start(): void {
    const bot = this.entityManager.createLocalOpponent(BOT_ID);
    this.gameStateManager.createSandboxPlayer(bot);
    this.respawnBot(bot);
  }

  applyDamage = (id: string, damage: number): void => {
    const player = this.gameStateManager.getPlayer(id);
    if (!player?.isAlive) return;
    const health = Math.max(0, player.health - damage);
    if (health === 0) this.callbacks.onPlayerDied(id);
    else this.callbacks.onPlayerDamaged(id, damage, health);
  };

  onMeleeAttack(attack: AttackEntity): void {
    const bot = this.entityManager.getEntityById(BOT_ID);
    const player = this.entityManager.getLocalPlayerEntity();
    const attacker = this.entityManager.getEntityById(attack.ownerId);
    const target = attack.ownerId === player.id ? bot : player;
    if (
      attacker &&
      target &&
      meleeSwingReachesHitbox(attack.currentPosition, attacker.position.angle, this.gameConfig.meleeRange, target)
    ) {
      this.applyDamage(target.id, this.gameConfig.meleeDamage);
    }
  }

  update(): void {
    const { entityManager, gameStateManager, time, gameConfig, attackController } = this;
    const player = entityManager.getLocalPlayerEntity();
    const bot = entityManager.getEntityById(BOT_ID);
    if (!bot) return;

    if (!gameStateManager.getPlayer(player.id)?.isAlive) {
      attackController.clear();
      this.callbacks.onPlayerRespawned(player.id, {
        x: gameConfig.gameWidth / 2,
        y: gameConfig.gameHeight / 2,
        angle: 0,
      });
      this.movementController.resetPositionTracking();
      this.respawnBot(bot);
      return;
    }
    const deathTime = gameStateManager.getPlayerDeathTime(bot.id);
    if (deathTime !== undefined) {
      if (time.frameTimestamp - deathTime >= gameConfig.respawnCooldownMs) this.respawnBot(bot);
      return;
    }

    const threats = attackController
      .getAttacks()
      .filter(
        (attack) =>
          attack.ownerId === player.id &&
          (attack.type === AttackTypeValue.Projectile || attack.type === AttackTypeValue.Special),
      );
    const direction = this.chooseDirection(bot, player, threats);
    bot.position = this.move(bot, direction, time.deltaTime);
    resolveCollisions(player, bot, gameConfig);

    const pivot = getWeaponPivot(bot);
    const angle = Math.atan2(player.position.x - pivot.x, pivot.y - player.position.y);
    const error = Math.atan2(Math.sin(angle - bot.position.angle), Math.cos(angle - bot.position.angle));
    const turn = gameConfig.rotationSpeedRadPerSec * time.deltaTime;
    bot.position.angle += clamp(error, -turn, turn);
    if (Math.abs(error) <= turn + AIM_TOLERANCE_RADIANS && this.cooldowns.getRemaining(time.frameTimestamp) === 0) {
      this.attackPlayer(bot, player);
    }
  }

  private attackPlayer(bot: Entity, player: Entity): void {
    const now = this.time.frameTimestamp;
    const inMeleeRange = meleeSwingReachesHitbox(
      getAttackPosition(bot),
      bot.position.angle,
      this.gameConfig.meleeRange,
      player,
    );
    let createAttack;
    if (inMeleeRange && this.cooldowns.getRemaining(now, AttackTypeValue.Melee) === 0) {
      createAttack = createMeleeAttack;
    } else if (!inMeleeRange && this.cooldowns.getRemaining(now, AttackTypeValue.Special) === 0) {
      createAttack = createSpecialAttack;
    } else if (this.cooldowns.getRemaining(now, AttackTypeValue.Projectile) === 0) {
      createAttack = createProjectileAttack;
    } else {
      return;
    }

    const attacks = createAttack(bot, this.gameConfig, now);
    this.cooldowns.update(attacks[0].type, now);
    this.callbacks.onAttackPerformed(attacks);
  }

  private respawnBot(bot: Entity): void {
    this.callbacks.onPlayerRespawned(bot.id, this.randomCorner(bot));
    this.cooldowns.clear();
  }

  private randomCorner(bot: Entity): Position {
    const { gameConfig, entityManager } = this;
    const player = entityManager.getLocalPlayerEntity();
    const corners = [
      { x: bot.width / 2, y: bot.height / 2 },
      { x: gameConfig.gameWidth - bot.width / 2, y: bot.height / 2 },
      { x: bot.width / 2, y: gameConfig.gameHeight - bot.height / 2 },
      { x: gameConfig.gameWidth - bot.width / 2, y: gameConfig.gameHeight - bot.height / 2 },
    ].filter(
      (p) =>
        Math.abs(p.x - player.position.x) >= (player.width + bot.width) / 2 ||
        Math.abs(p.y - player.position.y) >= (player.height + bot.height) / 2,
    );
    const corner = corners[Math.floor(Math.random() * corners.length)];
    return { ...corner, angle: Math.atan2(player.position.x - corner.x, corner.y - player.position.y) };
  }

  private move(bot: Entity, direction: Vector2D, seconds: number): Position {
    const distance = this.gameConfig.movementSpeed * seconds;
    return boundedPosition(
      {
        x: bot.position.x + direction.x * distance,
        y: bot.position.y + direction.y * distance,
        angle: bot.position.angle,
      },
      bot,
      this.gameConfig,
    );
  }

  private chooseDirection(bot: Entity, player: Entity, threats: AttackEntity[]): Vector2D {
    const { gameConfig } = this;
    const preferredDistance = bot.width + gameConfig.meleeRange;
    let best = DIRECTIONS[0];
    let bestScore = -Infinity;
    for (const direction of DIRECTIONS) {
      const next = this.move(bot, direction, MOVEMENT_LOOKAHEAD_SECONDS);
      const distance = Math.hypot(next.x - player.position.x, next.y - player.position.y);
      let score = -Math.abs(distance - preferredDistance);
      for (const attack of threats) {
        const distanceSquared = this.predictedDistanceSquaredToHitbox(bot, direction, attack);
        const attackRadius = attack.type === AttackTypeValue.Special ? gameConfig.specialRange : 0;
        const safeDistance = attackRadius + THREAT_CLEARANCE_MARGIN;
        // Give a threatened hitbox priority over maintaining firing distance.
        if (distanceSquared < safeDistance * safeDistance) {
          score -= (safeDistance - Math.sqrt(distanceSquared)) * THREAT_PENALTY_PER_DISTANCE_UNIT;
        }
      }
      if (score > bestScore) {
        bestScore = score;
        best = direction;
      }
    }
    return best;
  }

  private predictedDistanceSquaredToHitbox(bot: Entity, direction: Vector2D, attack: AttackEntity): number {
    const { gameConfig, time } = this;
    const remaining = (attack.creationTime + attack.lifetime - time.frameTimestamp) / 1000;
    const origin = attack.currentPosition;
    const velocity = attack.velocityVector;
    if (attack.type === AttackTypeValue.Special) {
      const blast = calculateExplosionPosition(origin, velocity, remaining, gameConfig);
      return distanceSquaredToHitbox(blast, this.move(bot, direction, remaining), bot);
    }

    const horizon = Math.min(PROJECTILE_LOOKAHEAD_SECONDS, remaining);
    let closestDistanceSquared = Infinity;
    for (let sample = 1; sample <= PROJECTILE_TIME_SAMPLES; sample++) {
      const sampleTime = (horizon * sample) / PROJECTILE_TIME_SAMPLES;
      const point = { x: origin.x + velocity.x * sampleTime, y: origin.y + velocity.y * sampleTime };
      closestDistanceSquared = Math.min(
        closestDistanceSquared,
        distanceSquaredToHitbox(point, this.move(bot, direction, sampleTime), bot),
      );
    }
    return closestDistanceSquared;
  }
}
