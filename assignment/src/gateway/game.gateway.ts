import {
  ConnectedSocket, MessageBody, type OnGatewayDisconnect, SubscribeMessage, WebSocketGateway, WebSocketServer,
} from '@nestjs/websockets';
import type { DomainEvent } from '../game/game-state';
import type { ClusterStatus } from './cluster-watch';
import { GameService } from './game.service';

/** The few Socket.IO members the gateway uses (keeps it testable without a real server). */
export interface ClientSocket {
  id: string;
  join(rooms: string | string[]): unknown;
}
export interface RoomServer {
  to(room: string): { emit(event: string, data: unknown): unknown };
}

/**
 * Socket.IO adapter of docs/08 §8.2, namespace /game (KR-04c, FR-M8-01/06). All rules live in GameService;
 * this class only maps messages to it and puts sockets in the rooms they are allowed to read.
 */
@WebSocketGateway({ namespace: '/game', cors: { origin: '*' } })
export class GameGateway implements OnGatewayDisconnect {
  @WebSocketServer()
  server!: RoomServer;

  /** Sockets of each authenticated player on this node, so rooms can follow role changes. */
  private readonly sockets = new Map<string, Map<string, ClientSocket>>();

  constructor(private readonly game: GameService) {}

  /**
   * Event sink for EventPublisher: one Socket.IO room per topic. A player who just became a wolf is moved into
   * the `wolves` room before the WolfTeam event of the same entry is sent (roles are only known after GameStarted).
   */
  broadcast(event: DomainEvent): void {
    if (event.name === 'RoleAssigned' && (event.data as { role?: string }).role === 'WOLF') {
      const playerId = event.topic.slice('player:'.length);
      this.sockets.get(playerId)?.forEach((sock) => sock.join('wolves'));
    }
    this.server?.to(event.topic).emit('event', event);
  }

  handleDisconnect(socket: ClientSocket): void {
    for (const [playerId, socks] of this.sockets) {
      socks.delete(socket.id);
      if (socks.size === 0) this.sockets.delete(playerId);
    }
  }

  clusterStatus(status: ClusterStatus): void {
    this.server?.to('game').emit('event', { offset: -1, topic: 'game', name: 'ClusterStatus', data: { status } });
  }

  @SubscribeMessage('join')
  async handleJoin(@ConnectedSocket() socket: ClientSocket, @MessageBody() msg: Record<string, unknown>) {
    socket.join('game'); // public room; joined before submit so the player also sees its own PlayerJoined
    const ack = await this.game.join(msg ?? {});
    if (ack.ok) this.enter(socket, ack.playerId);
    return ack;
  }

  @SubscribeMessage('resume')
  handleResume(@ConnectedSocket() socket: ClientSocket, @MessageBody() msg: Record<string, unknown>) {
    const ack = this.game.resume(msg ?? {});
    if (ack.ok) this.enter(socket, String(msg.playerId));
    return ack;
  }

  @SubscribeMessage('start')
  handleStart(@MessageBody() msg: Record<string, unknown>) {
    return this.game.start(msg ?? {});
  }

  @SubscribeMessage('nightAction')
  handleNightAction(@MessageBody() msg: Record<string, unknown>) {
    return this.game.nightAction(msg ?? {});
  }

  @SubscribeMessage('castVote')
  handleCastVote(@MessageBody() msg: Record<string, unknown>) {
    return this.game.castVote(msg ?? {});
  }

  /** Re-checks rooms (e.g. a wolf learns its role after GameStarted) and returns the player's view. */
  @SubscribeMessage('state')
  handleState(@ConnectedSocket() socket: ClientSocket, @MessageBody() msg: Record<string, unknown>) {
    const view = this.game.view(msg ?? {});
    if (view.ok === true) this.enter(socket, String(msg.playerId));
    return view;
  }

  private enter(socket: ClientSocket, playerId: string): void {
    socket.join(this.game.rooms(playerId));
    if (!this.sockets.has(playerId)) this.sockets.set(playerId, new Map());
    this.sockets.get(playerId)!.set(socket.id, socket);
  }
}
