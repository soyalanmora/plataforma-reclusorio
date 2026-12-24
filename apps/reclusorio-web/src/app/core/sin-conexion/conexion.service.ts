import { HttpErrorResponse } from '@angular/common/http';
import { Injectable, signal } from '@angular/core';

/**
 * ¿El error es de RED (no llegó al servidor o el servidor no está
 * disponible) y no una respuesta del backend? 0 = sin conexión / VPN caída;
 * 502-504 = nginx sin el backend (p. ej. durante un despliegue).
 */
export function esErrorDeRed(err: unknown): boolean {
  if (!(err instanceof HttpErrorResponse)) return false;
  return err.status === 0 || err.status === 502 || err.status === 503 || err.status === 504;
}

/** 409 del backend cuando otro envío con la misma Idempotency-Key sigue en curso. */
export function esEnvioEnCurso(err: unknown): boolean {
  if (!(err instanceof HttpErrorResponse) || err.status !== 409) return false;
  return JSON.stringify(err.error ?? '').includes('aún en curso');
}

const SONDEO_MS = 10_000;

/**
 * Estado de la conexión con SICOP (P17). `navigator.onLine` no basta: con la
 * VPN caída el equipo "tiene internet" pero el servidor no responde. Por eso
 * también cuenta como desconexión una petición que falla por red, y mientras
 * dure se sondea el servidor cada 10 s hasta que vuelva.
 */
@Injectable({ providedIn: 'root' })
export class ConexionService {
  readonly enLinea = signal(typeof navigator === 'undefined' ? true : navigator.onLine);
  private sondeo: ReturnType<typeof setInterval> | null = null;

  constructor() {
    if (typeof window === 'undefined') return;
    window.addEventListener('online', () => void this.comprobar());
    window.addEventListener('offline', () => this.marcarSinConexion());
    if (!navigator.onLine) this.marcarSinConexion();
  }

  /** Una petición falló por red: se marca sin conexión hasta que el servidor responda. */
  marcarSinConexion(): void {
    this.enLinea.set(false);
    this.sondeo ??= setInterval(() => void this.comprobar(), SONDEO_MS);
  }

  /** Pregunta al servidor (un archivo estático, sin caché) si ya hay conexión. */
  async comprobar(): Promise<boolean> {
    try {
      const r = await fetch(`/favicon.svg?sondeo=${Date.now()}`, {
        method: 'HEAD',
        cache: 'no-store',
      });
      if (!r.ok) throw new Error(String(r.status));
      this.enLinea.set(true);
      if (this.sondeo) clearInterval(this.sondeo);
      this.sondeo = null;
      return true;
    } catch {
      this.marcarSinConexion();
      return false;
    }
  }
}
