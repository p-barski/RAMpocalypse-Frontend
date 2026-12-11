import type { Entity } from './entity';
import type { Player } from './messageInterfaces';

export type GameState = 'waiting' | 'matchmaking' | 'lobbyReady' | 'playing' | 'ended';

export interface StateManager {
  getGameState(): GameState;
  setGameState(state: GameState): void;
  getWinnerId(): string;
  setWinnerId(winnerId: string): void;
  getPlayer(playerId: string): Player | undefined;
  addPlayer(player: Player): void;
  createSandboxPlayer(entity: Entity): void;
  updatePlayerHealth(playerId: string, health: number, isAlive?: boolean): void;
  setPlayerDeathTime(playerId: string, deathTime: number | undefined): void;
  getPlayerDeathTime(playerId: string): number | undefined;
  getAllPlayers(): Map<string, Player>;
  removePlayer(playerId: string): void;
  reset(): void;
  isPlaying(): boolean;
  isMatchmaking(): boolean;
  isLobbyReady(): boolean;
  hasEnded(): boolean;
  isWaiting(): boolean;
}
