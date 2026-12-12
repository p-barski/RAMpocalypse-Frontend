import { beforeEach, describe, expect, it } from 'vitest';
import { EntityAnimationController } from './entityAnimationController';
import type { SubEntity } from './interfaces/messageInterfaces';
import { PlayerEntityManager } from './playerEntityManager';
import { createTestWeapon } from './testHelpers/entityTestFactories';
import { MockGameConfig, MockTime } from './testHelpers/mocks';

describe('EntityAnimationController when an entity is deleted', () => {
  const config = new MockGameConfig();
  const sprite = { width: 32, height: 32 } as ImageBitmap;
  const spriteData = { url: 'test.png', width: 32, height: 32, scaleFactor: 1, opacity: 1 };
  let entityManager: PlayerEntityManager;
  let sut: EntityAnimationController;
  let time: MockTime;

  beforeEach(() => {
    time = new MockTime();
    const spriteManagerMock = { getSpriteImage: async () => sprite };
    entityManager = new PlayerEntityManager(spriteManagerMock, { x: 0, y: 0, angle: 0 }, spriteData, sprite);
    sut = new EntityAnimationController(config, entityManager, time);
  });

  async function spawn(id: string, children: SubEntity[] = []) {
    await entityManager.createRemoteEntity(id, { x: 0, y: 0, angle: 0 }, spriteData, children);
    return entityManager.getEntityById(id)!;
  }

  it('keeps the new entity fully visible when the old explosion was removed mid-fade', async () => {
    const explosion = await spawn('attack_1');
    sut.createExplosionAnimation(explosion.id);
    time.frameTimestamp = config.explosionLifetimeMs / 2;
    expect(sut.getAnimatedEntity(explosion).spriteData.opacity).toBeCloseTo(0.5);

    entityManager.removeRemoteEntity(explosion.id);
    const replacement = await spawn(explosion.id);
    expect(sut.getAnimatedEntity(replacement).spriteData.opacity).toBe(1);
  });

  it('keeps the new weapon at rest when the previous player left mid-switch', async () => {
    const weapon = createTestWeapon(spriteData, { x: 10, y: 0 });
    const player = await spawn('player_1', [weapon]);
    entityManager.switchWeaponArm(player.id);
    sut.createArmSwitchAnimation(player.id);
    time.frameTimestamp = config.armSwitchDurationMs / 2;
    expect(sut.getAnimatedEntity(player.subEntities[0]).position.y).toBeLessThan(0);

    entityManager.clearRemoteEntities();
    const replacement = await spawn(player.id, [weapon]);
    const newWeapon = replacement.subEntities[0];
    expect(sut.getAnimatedEntity(newWeapon).position).toEqual(newWeapon.position);
  });

  it('starts the new player with both feet down when the previous player left mid-stride', async () => {
    const player = await spawn('player_1');
    sut.getWalkingLegLifts(player);
    entityManager.updateEntityPosition(player.id, { x: 1, y: 0, angle: 0 });
    time.frameTimestamp = 16;
    time.deltaTime = 0.016;
    const lifts = sut.getWalkingLegLifts(player);
    expect(lifts.left + lifts.right).toBeGreaterThan(0);

    entityManager.removeRemoteEntity(player.id);
    const replacement = await spawn(player.id);
    expect(sut.getWalkingLegLifts(replacement)).toEqual({ left: 0, right: 0 });
  });
});
