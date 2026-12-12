import type { AttackType, AttackEntity, Position } from './messageInterfaces';

export type ApplyLocalDamage = (playerId: string, damage: number, projectileHit?: Position) => void;

export interface AttackController {
  performMeleeAttack(): void;
  performProjectileAttack(): void;
  performSpecialAttack(): void;
  switchArm(): void;
  getArmSwitchCdRemaining(): number;
  getCooldownRemaining(attackType: AttackType): number;
  addAttack(entity: AttackEntity): void;
  getAttacks(): AttackEntity[];
  update(applyLocalDamage?: ApplyLocalDamage): void;
  clear(): void;
}
