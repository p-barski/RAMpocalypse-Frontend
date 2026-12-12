import type { Entity } from './interfaces/entity';
import type { GameConfig } from './interfaces/gameConfig';
import type { Position, Vector2D } from './interfaces/messageInterfaces';
import { clamp } from './mathUtils';

export function boundedPosition(position: Position, entity: Entity, config: GameConfig): Position {
  return {
    x: clamp(position.x, entity.width / 2, config.gameWidth - entity.width / 2),
    y: clamp(position.y, entity.height / 2, config.gameHeight - entity.height / 2),
    angle: position.angle,
  };
}

// Taken from backend GameService.ResolvePlayerCollisions
export function resolveCollisions(player: Entity, bot: Entity, config: GameConfig): void {
  const combinedHalfWidth = (player.width + bot.width) / 2;
  const combinedHalfHeight = (player.height + bot.height) / 2;
  const overlapX = combinedHalfWidth - Math.abs(player.position.x - bot.position.x);
  const overlapY = combinedHalfHeight - Math.abs(player.position.y - bot.position.y);
  if (overlapX <= 0 || overlapY <= 0) return;

  const shouldSeparateHorizontally = overlapX / combinedHalfWidth < overlapY / combinedHalfHeight;
  const separationAxis = shouldSeparateHorizontally ? 'x' : 'y';
  const requiredSeparation = shouldSeparateHorizontally ? overlapX : overlapY;
  const arenaLength = shouldSeparateHorizontally ? config.gameWidth : config.gameHeight;
  const playerDirection = player.position[separationAxis] > bot.position[separationAxis] ? 1 : -1;

  function distanceToWallInPushDirection(entity: Entity, pushDirection: number): number {
    const center = entity.position[separationAxis];
    const halfExtent = (shouldSeparateHorizontally ? entity.width : entity.height) / 2;
    return pushDirection > 0 ? arenaLength - (center + halfExtent) : center - halfExtent;
  }

  // Split the overlap equally unless a wall limits how far one fighter can move.
  const availablePlayerTravel = distanceToWallInPushDirection(player, playerDirection);
  const availableBotTravel = distanceToWallInPushDirection(bot, -playerDirection);
  const minimumPlayerTravel = requiredSeparation - availableBotTravel;
  const playerTravel = clamp(requiredSeparation / 2, minimumPlayerTravel, availablePlayerTravel);
  const botTravel = requiredSeparation - playerTravel;
  player.position[separationAxis] += playerDirection * playerTravel;
  bot.position[separationAxis] -= playerDirection * botTravel;
}

export function distanceSquaredToHitbox(point: Vector2D, center: Vector2D, entity: Entity): number {
  const xDiff = Math.max(0, Math.abs(point.x - center.x) - entity.width / 2);
  const yDiff = Math.max(0, Math.abs(point.y - center.y) - entity.height / 2);
  return xDiff * xDiff + yDiff * yDiff;
}

export function projectileHitPosition(
  pathStart: Vector2D,
  pathEnd: Vector2D,
  target: Entity,
  velocity: Vector2D,
): Position | undefined {
  // Fractions 0 and 1 are the ends of this frame's path. Each axis narrows
  // the interval where the projectile can be inside the hitbox.
  let entryFraction = 0;
  let exitFraction = 1;
  for (const axis of ['x', 'y'] as const) {
    const halfExtent = (axis === 'x' ? target.width : target.height) / 2;
    const startOffsetFromCenter = pathStart[axis] - target.position[axis];
    const displacement = pathEnd[axis] - pathStart[axis];
    if (displacement === 0) {
      if (Math.abs(startOffsetFromCenter) > halfExtent) return;
      continue;
    }

    // The projectile can reach either boundary first, depending on its direction.
    const fractionAtLowerBound = (-halfExtent - startOffsetFromCenter) / displacement;
    const fractionAtUpperBound = (halfExtent - startOffsetFromCenter) / displacement;
    entryFraction = Math.max(entryFraction, Math.min(fractionAtLowerBound, fractionAtUpperBound));
    exitFraction = Math.min(exitFraction, Math.max(fractionAtLowerBound, fractionAtUpperBound));
  }
  if (entryFraction > exitFraction) return;
  return {
    x: pathStart.x + (pathEnd.x - pathStart.x) * entryFraction,
    y: pathStart.y + (pathEnd.y - pathStart.y) * entryFraction,
    angle: Math.atan2(-velocity.x, velocity.y),
  };
}

export function meleeSwingReachesHitbox(
  weaponTip: Vector2D,
  facingAngle: number,
  meleeRange: number,
  target: Entity,
): boolean {
  const left = target.position.x - target.width / 2;
  const top = target.position.y - target.height / 2;
  const right = left + target.width;
  const bottom = top + target.height;
  const closestX = clamp(weaponTip.x, left, right);
  const closestY = clamp(weaponTip.y, top, bottom);
  const closestPointOnEachEdge = [
    { x: closestX, y: top },
    { x: closestX, y: bottom },
    { x: left, y: closestY },
    { x: right, y: closestY },
  ];

  const rangeSquared = meleeRange * meleeRange;
  const facingX = Math.sin(facingAngle);
  const facingY = -Math.cos(facingAngle);
  return closestPointOnEachEdge.some((edgePoint) => {
    const offsetX = edgePoint.x - weaponTip.x;
    const offsetY = edgePoint.y - weaponTip.y;
    const distanceSquared = offsetX * offsetX + offsetY * offsetY;
    const distanceAlongFacingDirection = offsetX * facingX + offsetY * facingY;
    return distanceSquared <= rangeSquared && distanceAlongFacingDirection > 0;
  });
}

export function calculateExplosionPosition(
  point: Vector2D,
  velocity: Vector2D,
  secondsUntilExplosion: number,
  config: GameConfig,
): Position {
  const range = config.specialRange;
  return {
    x: clamp(point.x + velocity.x * secondsUntilExplosion, range, config.gameWidth - range),
    y: clamp(point.y + velocity.y * secondsUntilExplosion, range, config.gameHeight - range),
    angle: 0,
  };
}
