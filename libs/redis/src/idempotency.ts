import {
  CallHandler,
  ConflictException,
  ExecutionContext,
  Inject,
  Injectable,
  NestInterceptor,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type Redis from 'ioredis';
import { Observable, of, throwError } from 'rxjs';
import { catchError, tap } from 'rxjs/operators';
import { REDIS_CLIENT } from './redis.module';

export const IDEMPOTENT_KEY = 'idempotent';

export interface OpcionesIdempotencia {
  /**
   * Sin la cabecera la petición se procesa normal (sin protección). Para altas
   * que también usan clientes que no la mandan (Postman, scripts E2E).
   */
  opcional?: boolean;
}

interface MetadatosIdempotencia {
  ttl: number;
  opcional: boolean;
}

/**
 * Marca un handler como idempotente. El cliente debe enviar la cabecera
 * `Idempotency-Key`; reintentos con la misma clave devuelven la respuesta original
 * en lugar de ejecutar la operación de nuevo (§7.1, §12.2).
 */
export const Idempotent = (ttlSeconds = 86400, opciones: OpcionesIdempotencia = {}) =>
  SetMetadata(IDEMPOTENT_KEY, {
    ttl: ttlSeconds,
    opcional: opciones.opcional ?? false,
  } satisfies MetadatosIdempotencia);

interface StoredResult {
  status: 'processing' | 'done';
  body?: unknown;
}

/**
 * Interceptor de idempotencia respaldado en Redis. Registrar como APP_INTERCEPTOR;
 * solo actúa en handlers anotados con `@Idempotent()`.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly reflector: Reflector,
  ) {}

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    const meta = this.reflector.getAllAndOverride<MetadatosIdempotencia | undefined>(
      IDEMPOTENT_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!meta?.ttl) return next.handle();
    const { ttl } = meta;

    const req = context.switchToHttp().getRequest();
    const idemKey = req.headers['idempotency-key'];
    if (!idemKey) {
      if (meta.opcional) return next.handle();
      throw new ConflictException('Falta la cabecera Idempotency-Key');
    }

    const tenant = req.user?.tenantId ?? 'public';
    const redisKey = `idem:${tenant}:${req.method}:${req.baseUrl ?? ''}${req.path}:${idemKey}`;

    const existing = await this.redis.get(redisKey);
    if (existing) {
      const parsed = JSON.parse(existing) as StoredResult;
      if (parsed.status === 'processing') {
        throw new ConflictException('Operación con esa Idempotency-Key aún en curso');
      }
      return of(parsed.body); // replay de la respuesta original
    }

    // Reserva la clave (NX) marcando "en proceso" con TTL corto. Si otra
    // petición con la misma clave la ganó entre el GET y aquí (dos pestañas
    // reintentando a la vez), esta NO se ejecuta.
    const reservada = await this.redis.set(
      redisKey,
      JSON.stringify({ status: 'processing' }),
      'EX',
      120,
      'NX',
    );
    if (reservada !== 'OK') {
      throw new ConflictException('Operación con esa Idempotency-Key aún en curso');
    }

    return next.handle().pipe(
      tap((body) => {
        this.redis
          .set(redisKey, JSON.stringify({ status: 'done', body } satisfies StoredResult), 'EX', ttl)
          .catch(() => undefined);
      }),
      // Si falló (validación, regla de negocio...), libera la clave: el
      // reintento corregido no debe toparse con "aún en curso".
      catchError((err: unknown) => {
        this.redis.del(redisKey).catch(() => undefined);
        return throwError(() => err);
      }),
    );
  }
}
