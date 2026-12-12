import type {
  Player,
  Position,
  AttackEntity,
  AttackType,
  ChatMessageServer,
  ChatMessageType,
} from './interfaces/messageInterfaces';
import { AttackTypeValue } from './interfaces/messageInterfaces';
import type { CallbacksHandler } from './interfaces/callbacksHandler';
import type { GameConfig } from './interfaces/gameConfig';
import type { CommunicationService } from './interfaces/communicatonService';
import type { Arm, EntityManager } from './interfaces/entityManager';
import type { StateManager } from './interfaces/stateManager';
import type { InputHandler } from './interfaces/inputHandler';
import type { ViewportManager } from './interfaces/viewportManager';
import type { MovementController } from './interfaces/movementController';
import type { AttackController } from './interfaces/attackController';
import type { RenderingService } from './interfaces/renderingService';
import type { AudioController } from './interfaces/audioController';
import type { AnimationController } from './interfaces/animationController';
import type { GameTime } from './gameTime';
import type { GameSession } from './communicationServiceWrapperForLocalGameplay';
import type { LocalDuelController } from './interfaces/localDuelController';
import { sleepAsync } from './utils';

export class Game implements CallbacksHandler {
  public readonly gameConfig: GameConfig;
  public readonly communicationService: CommunicationService;
  public readonly gameSession: GameSession;
  public readonly entityManager: EntityManager;
  public readonly gameStateManager: StateManager;
  public readonly inputHandler: InputHandler;
  public readonly viewportManager: ViewportManager;
  public readonly movementController: MovementController;
  public readonly attackController: AttackController;
  public readonly renderingService: RenderingService;
  public readonly audioController: AudioController;
  public readonly animationController: AnimationController;
  public readonly time: GameTime;
  public readonly localDuel: LocalDuelController;
  private isExplicitlyStopped = false;
  private animationFrameId: number | null = null;
  private playerName: string;

  constructor(
    gameConfig: GameConfig,
    communicationService: CommunicationService,
    entityManager: EntityManager,
    gameStateManager: StateManager,
    inputHandler: InputHandler,
    viewportManager: ViewportManager,
    movementController: MovementController,
    attackController: AttackController,
    renderingService: RenderingService,
    audioController: AudioController,
    animationController: AnimationController,
    time: GameTime,
    gameSession: GameSession,
    localDuel: LocalDuelController,
    playerName: string = '',
  ) {
    this.gameConfig = gameConfig;
    this.communicationService = communicationService;
    this.gameSession = gameSession;
    this.entityManager = entityManager;
    this.gameStateManager = gameStateManager;
    this.inputHandler = inputHandler;
    this.viewportManager = viewportManager;
    this.movementController = movementController;
    this.attackController = attackController;
    this.renderingService = renderingService;
    this.audioController = audioController;
    this.animationController = animationController;
    this.time = time;
    this.localDuel = localDuel;
    this.playerName = playerName;
    this.inputHandler.setup(this.handleAttackInput, this.movementController.dash, this.handleSwitchArmInput);
  }

  start(): void {
    if (this.animationFrameId === null) {
      this.audioController.playLongRunningSound('/app/Cloud Dancer.mp3', 0.1, 'music');
      this.gameLoop();
    }
  }

  stop(): void {
    this.isExplicitlyStopped = true;
    if (this.animationFrameId !== null) {
      cancelAnimationFrame(this.animationFrameId);
      this.animationFrameId = null;
    }

    this.inputHandler.cleanup();
    this.viewportManager.cleanup();
    this.audioController.cleanup();
    this.communicationService.disconnect();
  }

  enterLocalSandbox(): void {
    this.gameSession.isOnlineMatch = false;
    this.entityManager.clearRemoteEntities();
    this.renderingService.clearDamageParticles();
    this.attackController.clear();
    const localPlayer = this.entityManager.getLocalPlayerEntity();
    // In case of dying in a match before
    this.entityManager.showPlayer(localPlayer.id, localPlayer.position);
    this.animationController.resetWalkState(localPlayer.id);
    this.gameStateManager.reset();
    this.gameStateManager.createSandboxPlayer(localPlayer);
    this.localDuel.start();
    this.movementController.resetPositionTracking();
    this.gameStateManager.setGameState('playing');
  }

  async connect(): Promise<void> {
    const localPlayer = this.entityManager.getLocalPlayerEntity();
    const playerId = await this.communicationService.connect();
    const playerState = this.gameStateManager.getPlayer(localPlayer.id);
    for (const attack of this.attackController.getAttacks()) {
      if (attack.ownerId === localPlayer.id) attack.ownerId = playerId;
    }
    this.gameStateManager.removePlayer(localPlayer.id);
    this.entityManager.updateLocalPlayerId(playerId);
    if (playerState) this.gameStateManager.addPlayer({ ...playerState, id: playerId });
    else this.gameStateManager.createSandboxPlayer(localPlayer);
    if (this.playerName) {
      await this.communicationService.setPlayerName(this.playerName);
    }
  }

  async setPlayerName(name: string): Promise<void> {
    this.playerName = name;
    await this.communicationService.setPlayerName(name);
  }

  async requestMatchmaking(): Promise<void> {
    if (this.gameStateManager.isMatchmaking()) return;
    if (this.gameStateManager.isPlaying() && this.gameSession.isOnlineMatch) return;
    if (!this.communicationService.isConnected()) return;
    // cleanup after match
    if (this.gameStateManager.hasEnded()) this.enterLocalSandbox();
    this.gameStateManager.setGameState('matchmaking');
    this.gameStateManager.setWinnerId('');
    await this.communicationService.requestMatchmaking();
  }

  async leaveGame(): Promise<void> {
    await this.communicationService.leaveGame();
    this.enterLocalSandbox();
  }

  async sendMessage(message: string, type: ChatMessageType): Promise<void> {
    await this.communicationService.sendMessage(message, type);
  }

  onMessageReceived = (_message: ChatMessageServer): void => {};

  onClose = async (error: Error | undefined): Promise<void> => {
    console.warn(`Lost connection with the server: ${error}`);
    this.enterLocalSandbox();
    let retryCounter = 1;
    while (!this.isExplicitlyStopped) {
      const reconnectTime = Math.min(250 * retryCounter, 8000);
      try {
        await this.connect();
        return;
      } catch (err) {
        console.warn(
          `Could not reconnect to the server. Current retry counter: ${retryCounter}. ` +
            `Will reconnect in ${reconnectTime}ms. ${err}`,
        );
      }
      await sleepAsync(reconnectTime);
      retryCounter++;
    }
  };

  onLobbyStart = async (_lobbyId: string, players: Player[]): Promise<void> => {
    const playerId = this.entityManager.getLocalPlayerEntity().id;
    if (!playerId) {
      console.error('Current player ID not available');
      return;
    }

    const currentPlayer = players.find((p) => p.id === playerId);
    if (!currentPlayer) {
      console.error(
        'Current player not found in lobby:',
        playerId,
        'Available players:',
        players.map((p) => p.id),
      );
      return;
    }

    this.entityManager.clearRemoteEntities();
    this.renderingService.clearDamageParticles();
    this.attackController.clear();
    this.gameStateManager.reset();
    this.gameStateManager.setGameState('lobbyReady');
    this.gameSession.isOnlineMatch = true;

    for (const player of players) {
      this.gameStateManager.addPlayer(player);
    }

    await sleepAsync(this.gameConfig.spawnProtectionMs);
    this.entityManager.showPlayer(playerId, currentPlayer.position);
    this.animationController.resetWalkState(playerId);
    await this.entityManager.updateLocalPlayerAppearance(currentPlayer);

    this.movementController.resetPositionTracking();

    for (const player of players) {
      if (player.id !== playerId && this.gameStateManager.getPlayer(player.id)) {
        await this.entityManager.createRemoteEntity(player.id, player.position, player.spriteData, player.subEntities);
        this.animationController.resetWalkState(player.id);
      }
    }

    this.gameStateManager.setGameState('playing');
  };

  onPlayerJoinedLobby = async (player: Player): Promise<void> => {
    const playerId = this.entityManager.getLocalPlayerEntity().id;
    if (player.id === playerId) return;

    this.gameStateManager.addPlayer(player);
    await sleepAsync(this.gameConfig.spawnProtectionMs);
    // Check in case player left
    if (!this.gameStateManager.getPlayer(player.id)) return;
    await this.entityManager.createRemoteEntity(player.id, player.position, player.spriteData, player.subEntities);
    this.animationController.resetWalkState(player.id);
  };

  onOtherPlayerPositionUpdated = async (playerId: string, position: Position): Promise<void> => {
    if (!this.entityManager.getEntityById(playerId)) return;
    this.entityManager.updateEntityPosition(playerId, position);
  };

  onPlayerLeftLobby = async (playerId: string): Promise<void> => {
    this.entityManager.removeRemoteEntity(playerId);
    this.gameStateManager.removePlayer(playerId);
    if (this.gameStateManager.getAllPlayers().size === 1) {
      this.enterLocalSandbox();
    }
  };

  onPositionCorrected = async (correctedPosition: Position): Promise<void> => {
    this.movementController.onPositionCorrected(correctedPosition);
    console.log('Position corrected by server:', correctedPosition);
  };

  onCollisionDetected = async (corrections: Record<string, Position>): Promise<void> => {
    const playerId = this.entityManager.getLocalPlayerEntity().id;

    for (const [otherPlayerId, position] of Object.entries(corrections)) {
      if (otherPlayerId !== playerId) {
        this.entityManager.updateEntityPosition(otherPlayerId, position);
      } else {
        this.movementController.onPositionCorrected(position);
      }
    }
  };

  onAttackPerformed = async (attackEntities: AttackEntity[]): Promise<void> => {
    this.applyAttackPerformedEffects(attackEntities);
  };

  applyAttackPerformedEffects = (attackEntities: AttackEntity[]): void => {
    for (const attackEntity of attackEntities) {
      this.attackController.addAttack(attackEntity);
      switch (attackEntity.type) {
        case AttackTypeValue.Melee:
          this.animationController.createMeleeAttackAnimation(attackEntity.ownerId);
          if (!this.gameSession.isOnlineMatch) this.localDuel.onMeleeAttack(attackEntity);
          break;
        case AttackTypeValue.Projectile:
          this.animationController.createProjectileAttackAnimation(attackEntity.ownerId);
          break;
        case AttackTypeValue.ProjectileHit:
          this.renderingService.spawnDamageParticle(attackEntity.currentPosition);
          break;
        case AttackTypeValue.Special:
          this.animationController.createSpecialAttackAnimation(attackEntity.ownerId);
          break;
        default:
          break;
      }
    }
    this.audioController.playShortRunningSound('/app/attack_swing.mp3', 0.5);
  };

  onArmSwitched = async (playerId: string): Promise<void> => {
    this.applyArmSwitchEffects(playerId);
  };

  applyArmSwitchEffects = (playerId: string): void => {
    if (!this.entityManager.getEntityById(playerId)) return;
    this.entityManager.switchWeaponArm(playerId);
    this.animationController.createArmSwitchAnimation(playerId);
  };

  onPlayerDamaged = async (playerId: string, _damage: number, newHealth: number): Promise<void> => {
    this.audioController.playShortRunningSound('/app/attack_damage.mp3', 0.3);
    this.gameStateManager.updatePlayerHealth(playerId, newHealth);
  };

  onPlayerDied = async (playerId: string): Promise<void> => {
    this.audioController.playShortRunningSound('/app/attack_damage.mp3', 0.2);
    this.audioController.playShortRunningSound('/app/player_death.mp3', 0.7);
    this.gameStateManager.updatePlayerHealth(playerId, 0, false);
    this.gameStateManager.setPlayerDeathTime(playerId, this.time.frameTimestamp);
    this.entityManager.hidePlayer(playerId);
  };

  onPlayerRespawned = async (playerId: string, position: Position): Promise<void> => {
    const player = this.gameStateManager.getPlayer(playerId);
    if (player) {
      player.position = position;
      this.gameStateManager.updatePlayerHealth(playerId, player.maxHealth, true);
    }
    this.gameStateManager.setPlayerDeathTime(playerId, undefined);
    this.entityManager.showPlayer(playerId, position);
    this.entityManager.setWeaponArm(playerId, this.calculateArmPointingTowardsCenter(position));
    this.animationController.resetWalkState(playerId);
  };

  onGameEnded = async (winnerId: string): Promise<void> => {
    this.gameStateManager.setGameState('ended');
    this.gameStateManager.setWinnerId(winnerId);
    sleepAsync(3000).then(() => {
      if (this.gameStateManager.hasEnded()) this.enterLocalSandbox();
    });
  };

  private applyLocalDamage = (playerId: string, damage: number, projectileHit?: Position): void => {
    this.localDuel.applyDamage(playerId, damage);
    if (projectileHit) this.renderingService.spawnDamageParticle(projectileHit);
  };

  private handleAttackInput = (attackType: AttackType): void => {
    if (!this.gameStateManager.isPlaying()) return;

    switch (attackType) {
      case AttackTypeValue.Melee:
        this.attackController.performMeleeAttack();
        break;
      case AttackTypeValue.Projectile:
        this.attackController.performProjectileAttack();
        break;
      case AttackTypeValue.Special:
        this.attackController.performSpecialAttack();
        break;
    }
  };

  private handleSwitchArmInput = (): void => {
    if (!this.gameStateManager.isPlaying()) return;
    this.attackController.switchArm();
  };

  private calculateArmPointingTowardsCenter(position: Position): Arm {
    return position.x < this.gameConfig.gameWidth / 2 ? 'right' : 'left';
  }

  private gameLoop(): void {
    this.time.update();
    if (this.gameStateManager.isPlaying()) {
      const local = !this.gameSession.isOnlineMatch;
      this.attackController.update(local ? this.applyLocalDamage : undefined);
      this.movementController.update();
      if (local) this.localDuel.update();
    }
    this.renderingService.render();
    this.animationFrameId = requestAnimationFrame(() => this.gameLoop());
  }
}
