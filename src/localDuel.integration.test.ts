import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockServer, type MockServer } from './testHelpers/mockServer';
import { createGame } from './createGame';
import type { Game } from './game';
import { DEFAULT_GAME_SETTINGS } from './gameSettings';
import type { Entity } from './interfaces/entity';
import { AttackTypeValue } from './interfaces/messageInterfaces';
import { createProjectileAttack, createSpecialAttack, getAttackPosition, getWeaponPivot } from './localAttackFactory';
import { resolveCollisions } from './localCombatGeometry';
import { SpriteLoader } from './spriteLoader';

describe('local duel', () => {
  let game: Game;
  let bot: Entity;
  let player: Entity;
  let server: MockServer;
  let ctx: CanvasRenderingContext2D;
  const damageSprite = { width: 80, height: 106 } as ImageBitmap;
  let nextFrame: FrameRequestCallback;

  function frame(ms = 16) {
    vi.advanceTimersByTime(ms);
    nextFrame(performance.now());
  }

  function trackDamageDraws() {
    const translate = vi.spyOn(ctx, 'translate');
    const rotate = vi.spyOn(ctx, 'rotate');
    const draw = vi.spyOn(ctx, 'drawImage');
    const getDamageSprites = () => draw.mock.calls.filter(([image]) => image === damageSprite);
    return { translate, rotate, draw, getDamageSprites };
  }

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      nextFrame = callback;
      return 1;
    });
    server = createMockServer('http://localhost:5027');
    vi.spyOn(SpriteLoader.prototype, 'getSpriteImage').mockImplementation(async (data) =>
      data.url === '/app/damage.png' ? damageSprite : ({ width: data.width, height: data.height } as ImageBitmap),
    );
    const canvas = document.createElement('canvas');
    ctx = canvas.getContext('2d')!;
    vi.spyOn(canvas, 'getContext').mockReturnValue(ctx);
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1920, 1080));
    game = await createGame(server.serverUrl, canvas, DEFAULT_GAME_SETTINGS);
    game.enterLocalSandbox();
    game.start();
    await game.connect();
    player = game.entityManager.getLocalPlayerEntity();
    bot = game.entityManager.getEntities().find((entity) => entity !== player && entity.id.startsWith('player_'))!;
  });

  afterEach(() => {
    game.stop();
    server.uninstall();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('gives the bot its own body and weapon entities using the player sprite', () => {
    expect(bot.spriteData).toEqual(player.spriteData);
    expect(bot).not.toBe(player);
    expect(bot.subEntities[0]).not.toBe(player.subEntities[0]);
    expect(bot.subEntities[0].id).not.toBe(player.subEntities[0].id);
  });

  it('moves the bot out of overlap when the player is against a wall', () => {
    player.position = { x: 300, y: player.height / 2, angle: 0 };
    bot.position = { x: 300, y: player.height, angle: 2 };
    resolveCollisions(player, bot, game.gameConfig);
    expect(player.position.y).toBe(player.height / 2);
    expect(bot.position.y - player.position.y).toBe(player.height);
    expect(bot.position.angle).toBe(2);
  });

  it('kills a stationary player and resets both fighters while matchmaking continues', async () => {
    await game.requestMatchmaking();
    player.position = { x: 700, y: 430, angle: 1 };
    game.gameStateManager.updatePlayerHealth(player.id, game.gameConfig.projectileDamage);
    game.gameStateManager.updatePlayerHealth(bot.id, 50);
    const died = vi.spyOn(game, 'onPlayerDied');
    for (let i = 0; i < 700 && !died.mock.calls.length; i++) frame();
    expect(died).toHaveBeenCalledWith(player.id);
    expect(player.position).toEqual({ x: 960, y: 540, angle: 0 });
    expect(bot.position).toMatchObject({ x: bot.width / 2, y: bot.height / 2 });
    for (const id of [bot.id, player.id]) {
      expect(game.gameStateManager.getPlayer(id)).toMatchObject({ health: 100, isAlive: true });
    }
    expect(game.attackController.getAttacks()).toHaveLength(0);
    expect(game.gameStateManager.isMatchmaking()).toBe(true);
    expect(server.hub.invokeSpy).not.toHaveBeenCalledWith('PerformProjectileAttack');
  });

  describe('bot attack selection', () => {
    beforeEach(() => {
      game.enterLocalSandbox();
      bot = game.entityManager.getEntityById(bot.id)!;
      bot.position = { x: 700, y: 800, angle: 0 };
    });

    it('chooses melee when its swing can hit and damages the player', () => {
      const tip = getAttackPosition(bot);
      player.position = { x: tip.x, y: tip.y - player.height / 2 - game.gameConfig.meleeRange / 2, angle: 0 };
      frame(0);
      expect(game.attackController.getAttacks()).toMatchObject([{ type: AttackTypeValue.Melee, ownerId: bot.id }]);
      expect(game.gameStateManager.getPlayer(player.id)?.health).toBe(100 - game.gameConfig.meleeDamage);
      expect(game.gameStateManager.getPlayer(bot.id)?.health).toBe(100);
      frame();
      expect(game.gameStateManager.getPlayer(player.id)?.health).toBe(100 - game.gameConfig.meleeDamage);
    });

    it('opens at range with special, uses projectiles during recharge, then uses special again', () => {
      const pivot = getWeaponPivot(bot);
      player.position = { x: pivot.x, y: pivot.y - bot.subEntities[0].height - 400, angle: 0 };
      const fired = vi.spyOn(game.attackController, 'addAttack');
      frame(0);
      expect(fired.mock.calls.map(([attack]) => attack.type)).toEqual([AttackTypeValue.Special]);
      frame(game.gameConfig.sharedAttackCooldownMs - 1);
      expect(fired).toHaveBeenCalledTimes(1);

      // Keep the duel going through a full special recharge.
      game.gameStateManager.updatePlayerHealth(player.id, 1000);
      for (let i = 0; i < 1000; i++) {
        frame();
        if (fired.mock.calls.filter(([attack]) => attack.type === AttackTypeValue.Special).length === 2) break;
      }
      const attacks = fired.mock.calls.map(([attack]) => attack);
      expect(attacks.length).toBeGreaterThan(2);
      expect(attacks.slice(1, -1).every((attack) => attack.type === AttackTypeValue.Projectile)).toBe(true);
      expect(attacks.at(-1)?.type).toBe(AttackTypeValue.Special);
      expect(attacks.at(-1)!.creationTime - attacks[0].creationTime).toBeGreaterThanOrEqual(
        game.gameConfig.specialCooldownMs,
      );
    });
  });

  it('anchors one damage sprite at the projectile entry point for 50 ms on a hit', () => {
    bot.position = { x: 700, y: 450, angle: 0 };
    game.gameStateManager.updatePlayerHealth(bot.id, game.gameConfig.projectileDamage);
    const { translate, rotate, draw, getDamageSprites } = trackDamageDraws();
    const [projectile] = createProjectileAttack(player, game.gameConfig, game.time.frameTimestamp);
    const left = bot.position.x - bot.width / 2;
    projectile.currentPosition = { x: left - 5, y: 460, angle: 0 };
    projectile.velocityVector = { x: 800, y: 0, angle: 0 };
    game.applyAttackPerformedEffects([projectile]);
    frame();
    expect(game.gameStateManager.getPlayer(bot.id)?.isAlive).toBe(false);
    expect(translate).toHaveBeenLastCalledWith(left, 460);
    expect(rotate).toHaveBeenLastCalledWith(-Math.PI / 2);
    expect(getDamageSprites()).toEqual([[damageSprite, -40, -106, 80, 106]]);
    draw.mockClear();
    frame(49);
    expect(getDamageSprites()).toHaveLength(1);
    draw.mockClear();
    frame(1);
    expect(getDamageSprites()).toHaveLength(0);
  });

  it('ignores server damage and death notifications without projectile impacts', () => {
    game.gameSession.isOnlineMatch = true;
    const { getDamageSprites } = trackDamageDraws();
    server.hub.emit('PlayerDamaged', player.id, 10, 90);
    server.hub.emit('PlayerDied', bot.id);
    frame();
    expect(getDamageSprites()).toHaveLength(0);
  });

  it('keeps overlapping server projectile hits at their own positions until each expires', () => {
    game.gameSession.isOnlineMatch = true;
    const { translate, rotate, draw, getDamageSprites } = trackDamageDraws();
    const [projectile] = createProjectileAttack(player, game.gameConfig, game.time.frameTimestamp);
    const hit = { ...projectile, type: AttackTypeValue.ProjectileHit };
    server.hub.emit('AttackPerformed', [{ ...hit, currentPosition: { x: 750, y: 520, angle: -Math.PI / 2 } }]);
    server.hub.emit('PlayerDamaged', player.id, 15, 85);
    frame(20);
    server.hub.emit('AttackPerformed', [
      { ...hit, id: 'second', currentPosition: { x: 420, y: 90, angle: Math.PI / 2 } },
    ]);
    server.hub.emit('PlayerDied', bot.id);
    draw.mockClear();
    frame(29);
    expect(getDamageSprites()).toHaveLength(2);
    expect(translate.mock.calls.slice(-2)).toEqual([
      [750, 520],
      [420, 90],
    ]);
    expect(rotate.mock.calls.slice(-2)).toEqual([[-Math.PI / 2], [Math.PI / 2]]);
    draw.mockClear();
    frame(1);
    expect(getDamageSprites()).toHaveLength(1);
    expect(translate).toHaveBeenLastCalledWith(420, 90);
    draw.mockClear();
    frame(20);
    expect(getDamageSprites()).toHaveLength(0);
  });

  it('resolves melee damage once and respawns a defeated bot after exactly three seconds', () => {
    const tip = getAttackPosition(player);
    bot.position = { x: tip.x, y: tip.y - bot.height / 2 - 10, angle: 0 };
    game.gameStateManager.updatePlayerHealth(bot.id, game.gameConfig.meleeDamage);
    const { getDamageSprites } = trackDamageDraws();
    game.attackController.performMeleeAttack();
    frame(0);
    expect(getDamageSprites()).toHaveLength(0);
    expect(game.entityManager.getEntities()).not.toContain(bot);
    frame(2999);
    expect(game.gameStateManager.getPlayer(bot.id)?.isAlive).toBe(false);
    vi.spyOn(Math, 'random').mockReturnValue(0.99);
    frame(1);
    expect(game.entityManager.getEntities()).toContain(bot);
    expect(game.gameStateManager.getPlayer(bot.id)?.health).toBe(100);
    expect(bot.position).toMatchObject({ x: 1920 - bot.width / 2, y: 1080 - bot.height / 2 });
  });

  it.each([AttackTypeValue.Projectile, AttackTypeValue.Special])('evades incoming attack type %s', (type) => {
    player.position = { x: 400, y: 500, angle: 0 };
    bot.position = { x: 970, y: 500, angle: 0 };
    const factory = type === AttackTypeValue.Special ? createSpecialAttack : createProjectileAttack;
    const [attack] = factory(player, game.gameConfig, game.time.frameTimestamp);
    attack.currentPosition = { x: 570, y: 500, angle: 0 };
    attack.velocityVector = { x: type === AttackTypeValue.Special ? 400 : 800, y: 0, angle: 0 };
    game.applyAttackPerformedEffects([attack]);
    for (let i = 0; i < 64; i++) frame();
    expect(game.gameStateManager.getPlayer(bot.id)?.health).toBe(100);
    expect(bot.position.y).not.toBe(500);
  });

  it('shows damage sprite for local projectile damage and none for explosion damage', () => {
    const { getDamageSprites, draw } = trackDamageDraws();
    const [shot] = createProjectileAttack(player, game.gameConfig, game.time.frameTimestamp);
    shot.currentPosition = { ...bot.position };
    game.applyAttackPerformedEffects([shot]);
    frame();
    expect(game.gameStateManager.getPlayer(bot.id)?.health).toBe(100 - game.gameConfig.projectileDamage);
    expect(getDamageSprites()).toHaveLength(1);
    draw.mockClear();
    const [special] = createSpecialAttack(player, game.gameConfig, game.time.frameTimestamp);
    special.currentPosition = { ...bot.position };
    special.velocityVector = { x: 0, y: 0, angle: 0 };
    game.applyAttackPerformedEffects([special]);
    frame(special.lifetime);
    expect(getDamageSprites()).toHaveLength(0);
    expect(game.gameStateManager.getPlayer(bot.id)?.health).toBe(
      100 - game.gameConfig.projectileDamage - game.gameConfig.specialDamage,
    );
  });

  it('removes pending bot respawns and local attacks for the duration of a regular match', async () => {
    await game.onPlayerDied(bot.id);
    game.attackController.performProjectileAttack();
    const local = game.gameStateManager.getPlayer(player.id)!;
    const joining = game.onLobbyStart('lobby', [local, { ...local, id: 'player_remote' }]);
    expect(game.entityManager.getEntityById(bot.id)).toBeUndefined();
    expect(game.gameStateManager.getPlayer(bot.id)).toBeUndefined();
    expect(game.attackController.getAttacks()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(game.gameConfig.spawnProtectionMs);
    await joining;
    frame(4000);
    expect(game.entityManager.getEntityById(bot.id)).toBeUndefined();
    expect(game.attackController.getAttacks()).toHaveLength(0);
    await game.onGameEnded(player.id);
    await vi.advanceTimersByTimeAsync(3000);
    const returned = game.entityManager.getEntityById(bot.id)!;
    const spawn = { ...returned.position };
    frame(16);
    expect(game.entityManager.getEntities()).toContain(returned);
    expect(returned.position).not.toEqual(spawn);
  });
});
