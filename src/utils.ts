import type { ChatMessageServer } from './interfaces/messageInterfaces';
import { Filter } from 'bad-words';

export const profanityFilter = new Filter();

export function sanitizePlayerName(name: string, maxNameLength = Infinity): string {
  return profanityFilter.clean(name.trim().slice(0, maxNameLength));
}

export function sleep(ms: number) {
  const start = Date.now();
  let now = start;
  while (now - start < ms) {
    now = Date.now();
  }
}

export async function sleepAsync(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export interface ChatMessage {
  text: string;
  ownerName: string;
  timestamp: string;
}

export function dateToChatTimestamp(date: Date): string {
  const hours = date.getHours().toString().padStart(2, '0');
  const minutes = date.getMinutes().toString().padStart(2, '0');
  const seconds = date.getSeconds().toString().padStart(2, '0');
  return `${hours}:${minutes}:${seconds}`;
}

export function convertChatMessageFromServer(message: ChatMessageServer): ChatMessage {
  return {
    text: profanityFilter.clean(message.text),
    ownerName: profanityFilter.clean(message.ownerName),
    timestamp: dateToChatTimestamp(new Date(message.timestamp)),
  };
}

export function capitalize(str: string): string {
  return str.charAt(0).toUpperCase() + str.slice(1);
}

export function formatKeyLabel(key: string): string {
  switch (key) {
    case ' ':
      return 'Space';
    case 'arrowleft':
      return 'Arrow Left';
    case 'arrowright':
      return 'Arrow Right';
    case 'arrowup':
      return 'Arrow Up';
    case 'arrowdown':
      return 'Arrow Down';
    default: {
      if (key.length === 1) {
        return key.toUpperCase();
      }
      return capitalize(key);
    }
  }
}

export function timestamp(): string {
  const now = new Date();
  return `${now.getHours()}:${now.getMinutes()}:${now.getSeconds()}.${now.getMilliseconds()}| `;
}

export function invertBitmap(bitmap: ImageBitmap): ImageBitmap {
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = canvas.getContext('2d')!;

  ctx.filter = 'invert(100%)';
  ctx.drawImage(bitmap, 0, 0);

  return canvas.transferToImageBitmap();
}
