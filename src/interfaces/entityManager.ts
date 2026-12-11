import type { Entity } from './entity';
import type { Player, Position, SpriteData, SubEntity } from './messageInterfaces';

export type Arm = 'left' | 'right';

export interface EntityManager {
  getEntities(): Entity[];
  getEntityById(id: string): Entity | undefined;
  getLocalPlayerEntity(): Entity;
  createLocalOpponent(id: string): Entity;
  clearRemoteEntities(): void;
  updateLocalPlayerId(playerId: string): void;
  updateLocalPlayerPosition(position: Position): void;
  updateLocalPlayerAppearance(player: Player): Promise<void>;
  updateEntityPosition(id: string, position: Position): void;
  createRemoteEntity(id: string, position: Position, spriteData: SpriteData, subEntities: SubEntity[]): Promise<void>;
  removeRemoteEntity(id: string): void;
  hidePlayer(playerId: string): void;
  showPlayer(playerId: string, position: Position): void;
  switchWeaponArm(playerId: string): void;
  setWeaponArm(playerId: string, arm: Arm): void;
}
