import type { ApplyLocalDamage } from './attackController';
import type { AttackEntity } from './messageInterfaces';

export interface LocalDuelController {
  start(): void;
  update(): void;
  onMeleeAttack(attack: AttackEntity): void;
  applyDamage: ApplyLocalDamage;
}
