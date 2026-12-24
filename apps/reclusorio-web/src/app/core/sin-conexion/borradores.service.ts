import { effect, inject, Injectable, signal } from '@angular/core';
import { AuthService } from '../auth.service';
import * as almacen from './almacen-local';

/** Lo que vive en el equipo un borrador o un envío pendiente (P17). */
export const RETENCION_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Formulario a medio llenar guardado en el equipo (P17). Lo ve SOLO el
 * usuario que lo capturó; se borra al guardarse, al pasar a la cola de
 * envíos, si el usuario lo descarta o a los 7 días.
 */
export interface Borrador {
  id: string;
  usuario: string;
  /** Tipo de formulario: 'audiencia', 'persona-alta', ... */
  formulario: string;
  /** Qué registro: idPersona, 'nueva', ... */
  contexto: string;
  /** Texto para la lista de la barra: "Audiencia · JUAN PÉREZ". */
  descripcion: string;
  /** Dónde se continúa: "/personas/<id>?pestana=audiencias". */
  ruta: string;
  datos: unknown;
  actualizado: number;
}

export type DatosBorrador = Pick<
  Borrador,
  'formulario' | 'contexto' | 'descripcion' | 'ruta' | 'datos'
>;

@Injectable({ providedIn: 'root' })
export class BorradoresService {
  private readonly auth = inject(AuthService);

  /** Borradores del usuario en sesión, del más reciente al más antiguo. */
  readonly lista = signal<Borrador[]>([]);

  /**
   * «Continuar» desde la barra superior: si el formulario ya está montado
   * (misma página), se reabre con su borrador aunque la URL no cambie.
   */
  readonly solicitud = signal<{ formulario: string; contexto: string; vez: number } | null>(null);

  continuar(borrador: Pick<Borrador, 'formulario' | 'contexto'>): void {
    this.solicitud.set({
      formulario: borrador.formulario,
      contexto: borrador.contexto,
      vez: Date.now(),
    });
  }

  constructor() {
    effect(() => {
      this.auth.username();
      void this.refrescar();
    });
  }

  private id(usuario: string, formulario: string, contexto: string): string {
    return `${usuario}|${formulario}|${contexto}`;
  }

  async guardar(datos: DatosBorrador, usuario = this.auth.username()): Promise<void> {
    if (!usuario) return;
    const borrador: Borrador = {
      ...datos,
      id: this.id(usuario, datos.formulario, datos.contexto),
      usuario,
      actualizado: Date.now(),
    };
    try {
      await almacen.guardar('borradores', borrador);
    } catch {
      return; // sin IndexedDB (modo privado restringido): no hay borrador
    }
    await this.refrescar();
  }

  async leer(formulario: string, contexto: string): Promise<Borrador | undefined> {
    const usuario = this.auth.username();
    if (!usuario) return undefined;
    try {
      const b = await almacen.leer<Borrador>('borradores', this.id(usuario, formulario, contexto));
      return b && Date.now() - b.actualizado < RETENCION_MS ? b : undefined;
    } catch {
      return undefined;
    }
  }

  async borrar(
    formulario: string,
    contexto: string,
    usuario = this.auth.username(),
  ): Promise<void> {
    if (!usuario) return;
    try {
      await almacen.borrar('borradores', this.id(usuario, formulario, contexto));
    } catch {
      return;
    }
    await this.refrescar();
  }

  /** Recarga la lista del usuario y elimina lo que pasó de 7 días (de cualquiera). */
  async refrescar(): Promise<void> {
    try {
      const todos = await almacen.todos<Borrador>('borradores');
      const vencidos = todos.filter((b) => Date.now() - b.actualizado >= RETENCION_MS);
      for (const b of vencidos) await almacen.borrar('borradores', b.id);
      const usuario = this.auth.username();
      this.lista.set(
        todos
          .filter((b) => usuario && b.usuario === usuario && !vencidos.includes(b))
          .sort((a, b) => b.actualizado - a.actualizado),
      );
    } catch {
      this.lista.set([]);
    }
  }
}
