import { AttackCooldowns } from './attackCooldowns';
import type { ApplyLocalDamage, AttackController } from './interfaces/attackController';
import type { EntityManager } from './interfaces/entityManager';
import type { StateManager } from './interfaces/stateManager';
import type { Time } from './interfaces/time';
import type { CommunicationService } from './interfaces/communicatonService';
import type { GameConfig } from './interfaces/gameConfig';
import type { AttackType, AttackEntity, SpriteData, Vector2D } from './interfaces/messageInterfaces';
import { AttackTypeValue } from './interfaces/messageInterfaces';
import {
  distanceSquaredToHitbox,
  projectileHitPosition,
  calculateExplosionPosition,
} from './localCombatGeometry';
import type { AnimationController } from './interfaces/animationController';
import type { AudioController } from './interfaces/audioController';

export class PlayerAttackController implements AttackController {
  private readonly cooldowns: AttackCooldowns;
  private readonly gameConfig: GameConfig;
  private readonly entityManager: EntityManager;
  private readonly communicationService: CommunicationService;
  private readonly gameStateManager: StateManager;
  private readonly animationController: AnimationController;
  private readonly audioController: AudioController;
  private readonly attackSprites: Map<AttackType, SpriteData>;
  private readonly time: Time;

  private readonly attacks: Map<string, AttackEntity> = new Map();
  private armSwitchEnd = 0;

  constructor(
    gameConfig: GameConfig,
    entityManager: EntityManager,
    communicationService: CommunicationService,
    gameStateManager: StateManager,
    animationController: AnimationController,
    audioController: AudioController,
    time: Time,
    attackSprites: Map<AttackType, SpriteData>,
  ) {
    this.gameConfig = gameConfig;
    this.entityManager = entityManager;
    this.communicationService = communicationService;
    this.gameStateManager = gameStateManager;
    this.animationController = animationController;
    this.audioController = audioController;
    this.time = time;
    this.attackSprites = attackSprites;
    this.cooldowns = new AttackCooldowns(gameConfig);
  }

  performMeleeAttack(): void {
    if (!this.canPerformAttack(AttackTypeValue.Melee)) return;
    this.cooldowns.update(AttackTypeValue.Melee, this.time.frameTimestamp);
    this.communicationService.performMeleeAttack();
  }

  performProjectileAttack(): void {
    if (!this.canPerformAttack(AttackTypeValue.Projectile)) return;
    this.cooldowns.update(AttackTypeValue.Projectile, this.time.frameTimestamp);
    this.communicationService.performProjectileAttack();
  }

  performSpecialAttack(): void {
    if (!this.canPerformAttack(AttackTypeValue.Special)) return;
    this.cooldowns.update(AttackTypeValue.Special, this.time.frameTimestamp);
    this.communicationService.performSpecialAttack();
  }

  switchArm(): void {
    if (this.isBlocked()) return;

    this.armSwitchEnd = this.time.frameTimestamp + this.gameConfig.armSwitchDurationMs;
    this.communicationService.switchArm();
  }

  getArmSwitchCdRemaining(): number {
    return Math.max(0, this.armSwitchEnd - this.time.frameTimestamp);
  }

  getCooldownRemaining(attackType: AttackType): number {
    return Math.max(this.cooldowns.getRemaining(this.time.frameTimestamp, attackType), this.getArmSwitchCdRemaining());
  }

  canPerformAttack(attackType: AttackType): boolean {
    return this.gameStateManager.isPlaying() && this.getCooldownRemaining(attackType) === 0;
  }

  addAttack(attackEntity: AttackEntity): void {
    switch (attackEntity.type) {
      case AttackTypeValue.ProjectileHit:
        this.attacks.delete(attackEntity.id);
        this.entityManager.removeRemoteEntity(attackEntity.id);
        return;
      case AttackTypeValue.Projectile:
      case AttackTypeValue.Special: {
        const delta = (this.time.frameTimestamp - attackEntity.creationTime) / 1000;
        attackEntity.currentPosition.x += attackEntity.velocityVector.x * delta;
        attackEntity.currentPosition.y += attackEntity.velocityVector.y * delta;
        break;
      }
    }
    this.entityManager.createRemoteEntity(
      attackEntity.id,
      attackEntity.currentPosition,
      this.attackSprites.get(attackEntity.type)!,
      [],
    );
    this.attacks.set(attackEntity.id, attackEntity);
  }

  getAttacks(): AttackEntity[] {
    return Array.from(this.attacks.values());
  }

  update(applyLocalDamage?: ApplyLocalDamage): void {
    const localId = this.entityManager.getLocalPlayerEntity().id;
    for (const [id, attack] of this.attacks) {
      const age = this.time.frameTimestamp - attack.creationTime;
      const expired = age >= attack.lifetime;
      const frameStartAge = Math.max(0, age - this.time.deltaTime * 1000);
      const seconds = Math.max(0, Math.min(age, attack.lifetime) - frameStartAge) / 1000;
      const from = { ...attack.currentPosition };
      const velocity = attack.velocityVector;
      const isSpecial = attack.type === AttackTypeValue.Special;
      const to = isSpecial
        ? calculateExplosionPosition(from, velocity, seconds, this.gameConfig)
        : { x: from.x + velocity.x * seconds, y: from.y + velocity.y * seconds, angle: from.angle };
      Object.assign(attack.currentPosition, to);

      if (isSpecial && expired) {
        this.explodeSpecial(attack, applyLocalDamage);
        this.attacks.delete(id);
        continue;
      }

      const hit =
        attack.type === AttackTypeValue.Projectile &&
        (applyLocalDamage || attack.ownerId === localId) &&
        this.hitPlayerWithProjectile(attack, from, applyLocalDamage);
      if (
        expired ||
        hit ||
        to.x < 0 ||
        to.y < 0 ||
        to.x > this.gameConfig.gameWidth ||
        to.y > this.gameConfig.gameHeight
      ) {
        this.entityManager.removeRemoteEntity(id);
        this.attacks.delete(id);
      }
    }
  }

  clear(): void {
    for (const id of this.attacks.keys()) this.entityManager.removeRemoteEntity(id);
    this.attacks.clear();
    this.cooldowns.clear();
    this.armSwitchEnd = 0;
  }

  private explodeSpecial(attack: AttackEntity, applyLocalDamage?: ApplyLocalDamage): void {
    if (applyLocalDamage) {
      const blastRadiusSquared = this.gameConfig.specialRange ** 2;
      for (const player of this.gameStateManager.getAllPlayers().values()) {
        const entity = this.entityManager.getEntityById(player.id);
        if (
          entity &&
          player.isAlive &&
          distanceSquaredToHitbox(attack.currentPosition, entity.position, entity) <= blastRadiusSquared
        ) {
          applyLocalDamage(player.id, this.gameConfig.specialDamage);
        }
      }
    } else if (attack.ownerId === this.entityManager.getLocalPlayerEntity().id) {
      this.communicationService.specialExplosion(attack.id);
    }
    this.audioController.playShortRunningSound('/app/special_explosion.mp3', 0.3);
    this.animationController.createExplosionAnimation(attack.id);
    setTimeout(() => this.entityManager.removeRemoteEntity(attack.id), this.gameConfig.explosionLifetimeMs);
  }

  private hitPlayerWithProjectile(attack: AttackEntity, from: Vector2D, applyLocalDamage?: ApplyLocalDamage): boolean {
    const to = attack.currentPosition;
    for (const player of this.gameStateManager.getAllPlayers().values()) {
      if (!player.isAlive || player.id === attack.ownerId) continue;
      const entity = this.entityManager.getEntityById(player.id);
      if (!entity) continue;
      if (applyLocalDamage) {
        const hit = projectileHitPosition(from, to, entity, attack.velocityVector);
        if (!hit) continue;
        applyLocalDamage(player.id, this.gameConfig.projectileDamage, hit);
      } else {
        if (distanceSquaredToHitbox(to, entity.position, entity) > 0) continue;
        this.communicationService.projectileHitPlayer(attack.id, player.id);
      }
      return true;
    }
    return false;
  }

  private isBlocked(): boolean {
    if (!this.gameStateManager.isPlaying()) return true;
    if (this.cooldowns.getRemaining(this.time.frameTimestamp) > 0) return true;
    if (this.time.frameTimestamp < this.armSwitchEnd) return true;
    return false;
  }
}
