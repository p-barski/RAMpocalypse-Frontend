import type { Animation, AnimationController, AnimationStep, LegLifts } from './interfaces/animationController';
import type { EntityManager } from './interfaces/entityManager';
import type { Time } from './interfaces/time';
import type { Position } from './interfaces/messageInterfaces';
import type { Entity } from './interfaces/entity';
import type { GameConfig } from './interfaces/gameConfig';
import { clamp, HALF_PI, TAU } from './mathUtils';

const STEP_ZERO: AnimationStep = { percent: 0, position: { x: 0, y: 0, angle: 0 }, opacity: 0, scaling: 0 };
const EXPLOSION_ANIMATION_STEPS: AnimationStep[] = [{ ...STEP_ZERO, percent: 1, opacity: -1, scaling: 0.6 }];

interface WalkState {
  x: number;
  y: number;
  lastMovedAt: number;
  phase: number;
  intensity: number;
}

export class EntityAnimationController implements AnimationController {
  // An entity may be removed before its last animation frame, and its ID can be reused.
  private readonly animations = new WeakMap<Entity, Animation>();
  private readonly walkStates = new WeakMap<Entity, WalkState>();
  private readonly gameConfig: GameConfig;
  private readonly entityManager: EntityManager;
  private readonly time: Time;

  private readonly WALK_CYCLE_S = 0.3;
  private readonly WALK_LIFT_RATIO = 0.06;
  private readonly WALK_STOP_DELAY_MS = 150;
  private readonly WALK_BLEND_S = 0.05;

  private readonly ARM_SWITCH_SEGMENTS = 8;
  private readonly ARM_SWITCH_LIFT_RATIO = 0.5;

  private readonly MELEE_WINDUP_END = 0.3;
  private readonly MELEE_SWEEP_END = 0.7;
  private readonly MELEE_SWEEP_SEGMENTS = 6;
  private readonly MELEE_SWEEP_DIRECTIONS = Array.from({ length: this.MELEE_SWEEP_SEGMENTS + 1 }, (_, i) => {
    const angle = -HALF_PI + (Math.PI * i) / this.MELEE_SWEEP_SEGMENTS;
    return {
      percent: this.MELEE_WINDUP_END + ((this.MELEE_SWEEP_END - this.MELEE_WINDUP_END) * i) / this.MELEE_SWEEP_SEGMENTS,
      angle,
      sin: Math.sin(angle),
      cos: Math.cos(angle),
    };
  });

  constructor(gameConfig: GameConfig, entityManager: EntityManager, time: Time) {
    this.gameConfig = gameConfig;
    this.entityManager = entityManager;
    this.time = time;
  }

  createMeleeAttackAnimation(playerId: string): void {
    const found = this.getWeaponForPlayer(playerId);
    if (found === undefined) {
      return;
    }
    const weapon = found.weapon;
    // Sweeps the weapon through the front-facing half circle (left -> forward -> right)
    // that matches melee hit-detection area
    const pivotDistance = this.gameConfig.meleeRange - weapon.height;
    const sweepKeyframes: AnimationStep[] = this.MELEE_SWEEP_DIRECTIONS.map(({ percent, angle, sin, cos }) => ({
      ...STEP_ZERO,
      percent,
      position: { x: pivotDistance * sin, y: -weapon.height - pivotDistance * cos, angle },
    }));
    sweepKeyframes.push({ ...STEP_ZERO, percent: 1 });

    const animation: Animation = {
      durationMiliseconds: this.gameConfig.sharedAttackCooldownMs,
      looping: false,
      startTime: this.time.frameTimestamp,
      steps: this.toAnimationSteps(sweepKeyframes),
    };
    this.animations.set(weapon, animation);
  }

  createProjectileAttackAnimation(playerId: string): void {
    const found = this.getWeaponForPlayer(playerId);
    if (found === undefined) {
      return;
    }
    const weapon = found.weapon;
    const fivePercentOfWeaponHeight = weapon.height * 0.05;
    const p0: Position = { x: 0, y: 0, angle: 0 };
    const steps: AnimationStep[] = [
      { ...STEP_ZERO, percent: 0.125, position: { ...p0, y: -2 * fivePercentOfWeaponHeight } },
      { ...STEP_ZERO, percent: 0.25, position: { ...p0, y: -fivePercentOfWeaponHeight } },
      { ...STEP_ZERO, percent: 1, position: { ...p0, y: 3 * fivePercentOfWeaponHeight } },
    ];
    const animation: Animation = {
      durationMiliseconds: this.gameConfig.sharedAttackCooldownMs,
      looping: false,
      startTime: this.time.frameTimestamp,
      steps,
    };
    this.animations.set(weapon, animation);
  }
  createSpecialAttackAnimation(playerId: string): void {
    this.createProjectileAttackAnimation(playerId);
  }

  createArmSwitchAnimation(playerId: string): void {
    const found = this.getWeaponForPlayer(playerId);
    if (found === undefined) {
      return;
    }
    const weapon = found.weapon;
    // Weapon is expected to already be in the new arm
    const startX = -2 * weapon.position.x;
    const lift = weapon.height * this.ARM_SWITCH_LIFT_RATIO;
    const spin = Math.sign(weapon.position.x) * TAU;
    const tossKeyframes: AnimationStep[] = Array.from({ length: this.ARM_SWITCH_SEGMENTS + 1 }, (_, i) => {
      const t = i / this.ARM_SWITCH_SEGMENTS;
      return {
        ...STEP_ZERO,
        percent: t,
        position: { x: startX * (1 - t), y: -4 * lift * t * (1 - t), angle: spin * t },
      };
    });

    const animation: Animation = {
      durationMiliseconds: this.gameConfig.armSwitchDurationMs,
      looping: false,
      startTime: this.time.frameTimestamp,
      steps: this.toAnimationSteps(tossKeyframes),
      ignoresParentAngle: true,
    };
    this.animations.set(weapon, animation);
  }

  // parentAngle - angle of the frame animation offsets are expressed in, on top of entity's own angle
  getAnimatedEntity(entity: Entity, parentAngle = 0): Entity {
    const animation = this.animations.get(entity);
    if (animation === undefined) {
      return entity;
    }
    let animationProgressPercent = (this.time.frameTimestamp - animation.startTime) / animation.durationMiliseconds;
    if (animationProgressPercent >= 1) {
      if (!animation.looping) {
        this.animations.delete(entity);
        return entity;
      }
      animationProgressPercent -= Math.trunc(animationProgressPercent);
    }

    let currentStep = STEP_ZERO;
    let nextStep = currentStep;
    let offsetX = 0;
    let offsetY = 0;
    let offsetAngle = 0;
    let offsetOpacity = 0;
    let offsetScaling = 0;
    for (const step of animation.steps) {
      currentStep = nextStep;
      nextStep = step;
      offsetX += currentStep.position.x;
      offsetY += currentStep.position.y;
      offsetAngle += currentStep.position.angle;
      offsetOpacity += currentStep.opacity;
      offsetScaling += currentStep.scaling;
      // Step at the same percent as the previous one is an instant offset, e.g. a starting offset at 0%
      if (animationProgressPercent <= step.percent && step.percent > currentStep.percent) {
        break;
      }
    }

    const stepProgressPercent =
      (animationProgressPercent - currentStep.percent) / (nextStep.percent - currentStep.percent);
    offsetX += nextStep.position.x * stepProgressPercent;
    offsetY += nextStep.position.y * stepProgressPercent;
    offsetAngle += nextStep.position.angle * stepProgressPercent;
    offsetOpacity += nextStep.opacity * stepProgressPercent;
    offsetScaling += nextStep.scaling * stepProgressPercent;
    const frameAngle = animation.ignoresParentAngle ? 0 : parentAngle + entity.position.angle;
    const cos = Math.cos(frameAngle);
    const sin = Math.sin(frameAngle);
    const newPosition: Position = {
      x: entity.position.x + (offsetX * cos - offsetY * sin),
      y: entity.position.y + (offsetX * sin + offsetY * cos),
      angle: entity.position.angle + offsetAngle,
    };
    const newEntity: Entity = {
      ...entity,
      position: newPosition,
      spriteData: {
        ...entity.spriteData,
        scaleFactor: entity.spriteData.scaleFactor + offsetScaling,
        opacity: entity.spriteData.opacity + offsetOpacity,
      },
    };
    return newEntity;
  }

  getWalkingLegLifts(player: Entity): LegLifts {
    const state = this.updateWalkState(player);
    const maxLift = player.height * this.WALK_LIFT_RATIO * state.intensity;
    return {
      left: Math.max(0, Math.sin(state.phase)) * maxLift,
      right: Math.max(0, -Math.sin(state.phase)) * maxLift,
    };
  }

  resetWalkState(entityId: string): void {
    const entity = this.entityManager.getEntityById(entityId);
    if (entity) this.walkStates.delete(entity);
  }

  createExplosionAnimation(id: string): void {
    const entity = this.entityManager.getEntityById(id);
    if (!entity) {
      console.error(`EntityAnimationController.createExplosionAnimation: Could not find entity of id ${id}`);
      return;
    }

    const animation: Animation = {
      durationMiliseconds: this.gameConfig.explosionLifetimeMs,
      looping: false,
      startTime: this.time.frameTimestamp,
      steps: EXPLOSION_ANIMATION_STEPS,
    };
    this.animations.set(entity, animation);
  }

  private updateWalkState(player: Entity): WalkState {
    let state = this.walkStates.get(player);
    if (!state) {
      state = { x: player.position.x, y: player.position.y, lastMovedAt: -Infinity, phase: 0, intensity: 0 };
      this.walkStates.set(player, state);
    }

    if (player.position.x !== state.x || player.position.y !== state.y) {
      state.x = player.position.x;
      state.y = player.position.y;
      state.lastMovedAt = this.time.frameTimestamp;
    }

    const isWalking = this.time.frameTimestamp - state.lastMovedAt <= this.WALK_STOP_DELAY_MS;
    const blendStep = this.time.deltaTime / this.WALK_BLEND_S;
    state.intensity = clamp(state.intensity + (isWalking ? blendStep : -blendStep), 0, 1);
    if (state.intensity > 0) {
      state.phase = (state.phase + (this.time.deltaTime / this.WALK_CYCLE_S) * TAU) % TAU;
    }
    return state;
  }

  private toAnimationSteps(keyframes: AnimationStep[]): AnimationStep[] {
    const steps: AnimationStep[] = [];
    let previous: Position = { x: 0, y: 0, angle: 0 };
    for (const { percent, position } of keyframes) {
      steps.push({
        ...STEP_ZERO,
        percent,
        position: { x: position.x - previous.x, y: position.y - previous.y, angle: position.angle - previous.angle },
      });
      previous = position;
    }
    return steps;
  }

  private getWeaponForPlayer(playerId: string): { player: Entity; weapon: Entity } | undefined {
    const entity = this.entityManager.getEntityById(playerId);
    if (entity === undefined) {
      console.error(`Player entity with id ${playerId} does not exist.`);
      return undefined;
    }
    let weapon: Entity | undefined;
    for (const subEntity of entity.subEntities) {
      if (subEntity.id.startsWith('weapon_')) {
        weapon = subEntity;
        break;
      }
    }
    if (weapon === undefined) {
      console.error(`Player with id ${playerId} has no weapon to attack with.`);
      return undefined;
    }
    return { player: entity, weapon };
  }
}
