import { Injectable, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { createClient, type RedisClientType } from 'redis';

@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private client: RedisClientType | null = null;
  private connected = false;

  async onModuleInit(): Promise<void> {
    const url = process.env.REDIS_URL || 'redis://localhost:6379';
    try {
      this.client = createClient({
        url,
        socket: {
          reconnectStrategy: (retries) => (retries > 5 ? false : Math.min(retries * 200, 2000)),
        },
      });
      this.client.on('error', (err) => {
        this.connected = false;
        console.warn('[RedisService] error:', err.message);
      });
      this.client.on('ready', () => {
        this.connected = true;
      });
      await this.client.connect();
      this.connected = true;
      console.log('[RedisService] Connected to Redis for feed management');
    } catch (err: any) {
      this.connected = false;
      console.warn('[RedisService] Connection failed:', err.message);
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.client && this.client.isOpen) {
      await this.client.quit();
    }
  }

  isReady(): boolean {
    return Boolean(this.client && this.connected && this.client.isOpen);
  }

  getClient(): RedisClientType | null {
    return this.isReady() ? this.client : null;
  }
}
