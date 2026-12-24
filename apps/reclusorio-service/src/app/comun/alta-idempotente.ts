import { applyDecorators } from '@nestjs/common';
import { ApiHeader } from '@nestjs/swagger';
import { Idempotent } from '@icms/redis';

/** 7 días: lo que vive en el navegador un borrador o un envío pendiente (P17). */
export const RETENCION_IDEMPOTENCIA_S = 7 * 24 * 60 * 60;

/**
 * Alta protegida contra duplicados (P17). Con `Idempotency-Key`, un reintento
 * con la misma clave devuelve la respuesta original en vez de crear otro
 * registro: el front la manda siempre, porque un envío pendiente por falta de
 * conexión puede haber llegado al servidor aunque la respuesta se perdiera.
 * La cabecera es opcional para Postman y los scripts.
 */
export function AltaIdempotente() {
  return applyDecorators(
    Idempotent(RETENCION_IDEMPOTENCIA_S, { opcional: true }),
    ApiHeader({
      name: 'Idempotency-Key',
      required: false,
      description: 'UUID; reintentar con la misma clave no duplica el alta',
    }),
  );
}
