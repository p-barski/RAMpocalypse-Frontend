import type { GameConfig } from './interfaces/gameConfig';
import { AttackTypeValue, type AttackType } from './interfaces/messageInterfaces';

export class AttackCooldowns {
  private readonly cooldownMsByType: ReadonlyMap<AttackType, number>;
  private readonly sharedCooldownMs: number;
  private readonly readyAt = new Map<AttackType, number>();
  private sharedReadyAt = 0;

  constructor(config: GameConfig, multiplier = 1) {
    this.cooldownMsByType = new Map([
      [AttackTypeValue.Melee, config.meleeCooldownMs * multiplier],
      [AttackTypeValue.Projectile, config.projectileCooldownMs * multiplier],
      [AttackTypeValue.Special, config.specialCooldownMs * multiplier],
    ]);
    this.sharedCooldownMs = config.sharedAttackCooldownMs * multiplier;
  }

  // no type will return remaining shared cooldown
  getRemaining(now: number, type?: AttackType): number {
    const attackReadyAt = type === undefined ? 0 : (this.readyAt.get(type) ?? 0);
    return Math.max(0, Math.max(this.sharedReadyAt, attackReadyAt) - now);
  }

  update(type: AttackType, now: number): void {
    const cooldownMs = this.cooldownMsByType.get(type);
    if (cooldownMs === undefined) return;
    this.readyAt.set(type, now + cooldownMs);
    this.sharedReadyAt = now + this.sharedCooldownMs;
  }

  clear(): void {
    this.readyAt.clear();
    this.sharedReadyAt = 0;
  }
}
