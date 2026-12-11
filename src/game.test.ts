import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Game } from './game';
import type { Entity } from './interfaces/entity';
import type { Player } from './interfaces/messageInterfaces';
import {
  createMockCommunicationService,
  createMockEntityManager,
  createMockStateManager,
  createMockMovementController,
  createMockAttackController,
  createMockRenderingService,
  createMockAudioController,
  createMockAnimationController,
  createMockViewportManager,
  createMockInputHandler,
  MockGameConfig,
} from './testHelpers/mocks';
import { createTestLocalPlayerWithWeapon } from './testHelpers/entityTestFactories';
import { GameTime } from './gameTime';

describe('Game', () => {
  let sut: Game;
  let mockEntityManager: ReturnType<typeof createMockEntityManager>;
  let mockGameStateManager: ReturnType<typeof createMockStateManager>;
  let mockCommunicationService: ReturnType<typeof createMockCommunicationService>;
  let mockGameConfig: MockGameConfig;

  function createSut(playerName = ''): Game {
    return new Game(
      mockGameConfig,
      mockCommunicationService,
      mockEntityManager,
      mockGameStateManager,
      createMockInputHandler(),
      createMockViewportManager(),
      createMockMovementController(),
      createMockAttackController(),
      createMockRenderingService(),
      createMockAudioController(),
      createMockAnimationController(),
      new GameTime(),
      { isOnlineMatch: false },
      { start: vi.fn(), update: vi.fn(), onMeleeAttack: vi.fn(), applyDamage: vi.fn() },
      playerName,
    );
  }

  beforeEach(() => {
    vi.useFakeTimers();
    mockEntityManager = createMockEntityManager();
    mockGameStateManager = createMockStateManager();
    mockCommunicationService = createMockCommunicationService();
    mockCommunicationService.connect.mockResolvedValue('local');
    mockGameConfig = new MockGameConfig();
    mockGameConfig.spawnProtectionMs = 1000;

    mockEntityManager.getLocalPlayerEntity.mockReturnValue(
      createTestLocalPlayerWithWeapon({ x: 500, y: 400, angle: 0 }, 'local'),
    );

    sut = createSut();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('onPlayerJoinedLobby', () => {
    const remotePlayer: Player = {
      id: 'remote',
      position: { x: 1, y: 2, angle: 0 },
      spriteData: { url: '/sprite.png', width: 10, height: 10, scaleFactor: 1, opacity: 1 },
      subEntities: [],
      health: 100,
      maxHealth: 100,
      isAlive: true,
    };

    it('tracks the joining player immediately but does not create their entity yet', async () => {
      const promise = sut.onPlayerJoinedLobby(remotePlayer);

      expect(mockGameStateManager.addPlayer).toHaveBeenCalledWith(remotePlayer);
      expect(mockEntityManager.createRemoteEntity).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(mockGameConfig.spawnProtectionMs);
      await promise;
    });

    it('creates the remote entity only once spawn protection has elapsed', async () => {
      mockGameStateManager.getPlayer.mockReturnValue(remotePlayer);
      const promise = sut.onPlayerJoinedLobby(remotePlayer);

      await vi.advanceTimersByTimeAsync(mockGameConfig.spawnProtectionMs - 1);
      expect(mockEntityManager.createRemoteEntity).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      await promise;

      expect(mockEntityManager.createRemoteEntity).toHaveBeenCalledWith(
        remotePlayer.id,
        remotePlayer.position,
        remotePlayer.spriteData,
        remotePlayer.subEntities,
      );
    });

    it('does not reveal a player who already left during the protection window', async () => {
      mockGameStateManager.getPlayer.mockReturnValue(undefined); // left/removed before the delay elapsed
      const promise = sut.onPlayerJoinedLobby(remotePlayer);

      await vi.advanceTimersByTimeAsync(mockGameConfig.spawnProtectionMs);
      await promise;

      expect(mockEntityManager.createRemoteEntity).not.toHaveBeenCalled();
    });

    it('does nothing for the local player themselves', async () => {
      await sut.onPlayerJoinedLobby({ ...remotePlayer, id: 'local' });

      expect(mockGameStateManager.addPlayer).not.toHaveBeenCalled();
      expect(mockEntityManager.createRemoteEntity).not.toHaveBeenCalled();
    });
  });

  describe('after losing a match', () => {
    it('shows the local player again once back in the local sandbox', async () => {
      await sut.onPlayerDied('local');
      expect(mockEntityManager.hidePlayer).toHaveBeenCalledWith('local');

      mockGameStateManager.hasEnded.mockReturnValue(true);
      await sut.onGameEnded('remote');
      await vi.advanceTimersByTimeAsync(3000);

      expect(mockEntityManager.showPlayer).toHaveBeenCalledWith('local', { x: 500, y: 400, angle: 0 });
    });

    it('does not switch to the local sandbox if the player requeued from the end screen', async () => {
      mockCommunicationService.isConnected.mockReturnValue(true);
      mockGameStateManager.hasEnded.mockReturnValue(true);
      await sut.onGameEnded('remote');

      await sut.requestMatchmaking();
      expect(mockEntityManager.clearRemoteEntities).toHaveBeenCalledTimes(1);
      expect(mockGameStateManager.setGameState).toHaveBeenLastCalledWith('matchmaking');

      mockGameStateManager.hasEnded.mockReturnValue(false);
      await vi.advanceTimersByTimeAsync(3000);

      expect(mockEntityManager.clearRemoteEntities).toHaveBeenCalledTimes(1);
      expect(mockGameStateManager.setGameState).toHaveBeenLastCalledWith('matchmaking');
    });
  });

  describe('onOtherPlayerPositionUpdated', () => {
    it('ignores updates for players whose entity has not been revealed yet', async () => {
      mockEntityManager.getEntityById.mockReturnValue(undefined);

      await sut.onOtherPlayerPositionUpdated('remote', { x: 5, y: 5, angle: 0 });

      expect(mockEntityManager.updateEntityPosition).not.toHaveBeenCalled();
    });

    it('applies updates once the entity exists', async () => {
      mockEntityManager.getEntityById.mockReturnValue({ id: 'remote' } as Entity);
      const position = { x: 5, y: 5, angle: 0 };

      await sut.onOtherPlayerPositionUpdated('remote', position);

      expect(mockEntityManager.updateEntityPosition).toHaveBeenCalledWith('remote', position);
    });
  });

  describe('onPlayerRespawned', () => {
    it('puts the weapon in the right arm when respawning on the left side', async () => {
      await sut.onPlayerRespawned('remote', { x: mockGameConfig.gameWidth / 4, y: 5, angle: 0 });

      expect(mockEntityManager.setWeaponArm).toHaveBeenCalledWith('remote', 'right');
    });

    it('puts the weapon in the left arm when respawning on the right side', async () => {
      await sut.onPlayerRespawned('remote', { x: (mockGameConfig.gameWidth * 3) / 4, y: 5, angle: 0 });

      expect(mockEntityManager.setWeaponArm).toHaveBeenCalledWith('remote', 'left');
    });
  });

  describe('onArmSwitched', () => {
    it('ignores switches of players whose entity has not been revealed yet', async () => {
      mockEntityManager.getEntityById.mockReturnValue(undefined);

      await sut.onArmSwitched('remote');

      expect(mockEntityManager.switchWeaponArm).not.toHaveBeenCalled();
    });

    it('moves the weapon to the other arm', async () => {
      mockEntityManager.getEntityById.mockReturnValue({ id: 'remote' } as Entity);

      await sut.onArmSwitched('remote');

      expect(mockEntityManager.switchWeaponArm).toHaveBeenCalledWith('remote');
    });
  });

  describe('connect', () => {
    it('does not send a name to the server when none is configured', async () => {
      await sut.connect();

      expect(mockCommunicationService.setPlayerName).not.toHaveBeenCalled();
    });

    it('sends the configured player name to the server after connecting', async () => {
      sut = createSut('Alice');

      await sut.connect();

      expect(mockCommunicationService.setPlayerName).toHaveBeenCalledWith('Alice');
    });
  });

  describe('setPlayerName', () => {
    it('pushes the new name to the server immediately while connected', async () => {
      mockCommunicationService.isConnected.mockReturnValue(true);

      await sut.setPlayerName('Bob');

      expect(mockCommunicationService.setPlayerName).toHaveBeenCalledWith('Bob');
    });

    it('uses the updated name on the next connect (e.g. after a reconnect)', async () => {
      mockCommunicationService.isConnected.mockReturnValue(false);
      await sut.setPlayerName('Bob');
      mockCommunicationService.setPlayerName.mockClear();

      await sut.connect();

      expect(mockCommunicationService.setPlayerName).toHaveBeenCalledWith('Bob');
    });
  });
});
