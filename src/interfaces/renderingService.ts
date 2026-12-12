import type { Position } from './messageInterfaces';

export interface RenderingService {
  render(): void;
  spawnDamageParticle(hit: Position): void;
  clearDamageParticles(): void;
}
