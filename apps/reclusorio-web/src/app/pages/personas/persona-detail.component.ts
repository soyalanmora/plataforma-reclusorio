import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { FormsModule, NgForm } from '@angular/forms';
import { ApiService } from '../../core/api.service';
import { ToastService } from '../../core/toast.service';
import { PermisoDirective } from '../../core/permiso.directive';
import { BibliotecaArchivosComponent } from '../../shared/biblioteca-archivos.component';
import { PersonaFormComponent } from './persona-form.component';
import { ActividadIngresosComponent } from './actividad-ingresos.component';
import { ActividadMovimientosComponent } from './actividad-movimientos.component';
import { ActividadAudienciasComponent } from './actividad-audiencias.component';
import { ActividadTrasladosComponent } from './actividad-traslados.component';
import { ActividadIncidenciasComponent } from './actividad-incidencias.component';
import { nombreCompleto } from './personas-list.component';
import { Domicilio, Persona, PersonaDetalle } from '../../core/models';
import { calcularEdad } from '../../core/edad';
import { mensajeDe } from '../../core/problem';
import { MapaDomicilioComponent } from '../../shared/mapa-domicilio.component';
import { DomicilioFormComponent } from '../../shared/domicilio-form.component';
import { ModalFormulario } from '../../shared/modal-formulario/modal-formulario';
import { presentarErrorFormulario, validarFormulario } from '../../core/validacion-formulario';
import { IconoComponent } from '../../shared/icono.component';
import { AvisoBorradorComponent } from '../../shared/aviso-borrador.component';
import { autoguardado } from '../../core/sin-conexion/autoguardado';
import { BorradoresService } from '../../core/sin-conexion/borradores.service';
import { PendientesService } from '../../core/sin-conexion/pendientes.service';
import { avisarResultado } from '../../core/sin-conexion/avisos';

type Pestana =
  | 'datos'
  | 'domicilios'
  | 'ingresos'
  | 'movimientos'
  | 'audiencias'
  | 'traslados'
  | 'incidencias'
  | 'archivos';

const PESTANAS: { clave: Pestana; etiqueta: string; numero: string }[] = [
  { clave: 'datos', etiqueta: 'Datos generales', numero: '01' },
  { clave: 'domicilios', etiqueta: 'Domicilios', numero: '02' },
  { clave: 'ingresos', etiqueta: 'Ingresos / Libertades', numero: '03' },
  { clave: 'movimientos', etiqueta: 'Movimientos', numero: '04' },
  { clave: 'audiencias', etiqueta: 'Audiencias', numero: '05' },
  { clave: 'traslados', etiqueta: 'Traslados', numero: '06' },
  { clave: 'incidencias', etiqueta: 'Incidencias', numero: '07' },
  { clave: 'archivos', etiqueta: 'Archivos', numero: '08' },
];

/** Expediente de la persona (RF-PER-004): datos, domicilios y actividades. */
@Component({
  selector: 'rw-persona-detail',
  standalone: true,
  imports: [
    DatePipe,
    DecimalPipe,
    RouterLink,
    FormsModule,
    PermisoDirective,
    BibliotecaArchivosComponent,
    PersonaFormComponent,
    ActividadIngresosComponent,
    ActividadMovimientosComponent,
    ActividadAudienciasComponent,
    ActividadTrasladosComponent,
    ActividadIncidenciasComponent,
    MapaDomicilioComponent,
    DomicilioFormComponent,
    ModalFormulario,
    IconoComponent,
    AvisoBorradorComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './persona-detail.component.html',
})
export class PersonaDetailComponent {
  private readonly api = inject(ApiService);
  private readonly toast = inject(ToastService);
  private readonly borradores = inject(BorradoresService);
  private readonly pendientes = inject(PendientesService);

  /** Enlazado desde el parámetro de la ruta (withComponentInputBinding). */
  readonly idPersona = input.required<string>();
  /** `?pestana=audiencias` (p. ej. desde el aviso "Audiencia próxima") abre esa pestaña. */
  readonly pestanaInicial = input<string | undefined>(undefined, { alias: 'pestana' });

  readonly persona = signal<PersonaDetalle | null>(null);
  readonly error = signal<string | null>(null);
  readonly pestana = signal<Pestana>('datos');
  readonly editando = signal(false);
  readonly mostrarFormDomicilio = signal(false);
  readonly guardandoDomicilio = signal(false);
  readonly errorDomicilio = signal<string | null>(null);
  /** Domicilio en edición dentro del modal; null = alta de domicilio. */
  readonly domicilioEnEdicion = signal<Domicilio | null>(null);

  readonly pestanas = PESTANAS;

  /** Domicilio guardado cuyo mapa (solo lectura) está desplegado. */
  readonly mapaAbierto = signal<string | null>(null);

  /** Formulario de domicilio del modal (existe solo con el modal abierto). */
  private readonly formDomicilio = viewChild<DomicilioFormComponent>('formDomicilio');
  /** Cambia solo al cargar otra persona (no en cada recarga del expediente). */
  private readonly idCargado = computed(() => this.persona()?.idPersona ?? null);

  /** El domicilio que se captura se guarda solo en el equipo (P17). */
  readonly borradorDomicilio = autoguardado({
    formulario: 'domicilio',
    contexto: () => `${this.idPersona()}:${this.domicilioEnEdicion()?.idDomicilio ?? 'nuevo'}`,
    activo: () => this.mostrarFormDomicilio() && !!this.formDomicilio(),
    capturar: () => this.formDomicilio()?.domicilio ?? null,
    aplicar: (datos: object | null) => {
      if (datos) this.formDomicilio()?.restaurar(datos);
    },
    descripcion: () => this.descripcionDomicilio(),
    ruta: () => `/personas/${this.idPersona()}?pestana=domicilios`,
  });

  constructor() {
    effect(() => {
      const id = this.idPersona();
      if (id) void this.cargar(id);
    });
    effect(() => {
      const solicitada = this.pestanaInicial();
      const valida = PESTANAS.find((p) => p.clave === solicitada);
      if (valida) this.pestana.set(valida.clave);
    });
    // Modal de domicilio recién montado: foto base y, si hay, su borrador.
    effect(() => {
      if (this.formDomicilio()) untracked(() => void this.borradorDomicilio.iniciar());
    });
    // Al entrar a «Datos» o «Domicilios» con una captura a medias, se reabre.
    effect(() => {
      const pestana = this.pestana();
      if (this.idCargado()) untracked(() => void this.abrirBorradores(pestana));
    });
    // «Continuar» desde la barra superior estando ya en este expediente.
    effect(() => {
      const pedido = this.borradores.solicitud();
      untracked(() => {
        if (!pedido?.contexto.startsWith(this.idPersona())) return;
        const destino =
          pedido.formulario === 'persona-edicion'
            ? 'datos'
            : pedido.formulario === 'domicilio'
              ? 'domicilios'
              : null;
        if (!destino) return;
        this.pestana.set(destino);
        void this.abrirBorradores(destino);
      });
    });
    // Cambios capturados sin conexión ya subieron: se recarga el expediente.
    effect(() => {
      const envio = this.pendientes.ultimoEnvio();
      untracked(() => {
        const id = this.idPersona();
        const propio = envio?.formulario === 'persona-edicion' || envio?.formulario === 'domicilio';
        if (propio && envio.contexto.startsWith(id)) void this.cargar(id);
      });
    });
  }

  /** Reabre la edición o el domicilio que se quedaron a medias (P17). */
  private async abrirBorradores(pestana: Pestana): Promise<void> {
    if (pestana !== 'datos' && pestana !== 'domicilios') return;
    await this.borradores.refrescar();
    if (this.editando() || this.mostrarFormDomicilio() || this.pestana() !== pestana) return;
    const id = this.idPersona();
    const mios = this.borradores.lista();
    if (pestana === 'datos') {
      if (mios.some((b) => b.formulario === 'persona-edicion' && b.contexto === id)) {
        this.editando.set(true);
      }
      return;
    }
    const borrador = mios.find(
      (b) => b.formulario === 'domicilio' && b.contexto.startsWith(`${id}:`),
    );
    if (!borrador) return;
    const idDomicilio = borrador.contexto.slice(id.length + 1);
    if (idDomicilio === 'nuevo') {
      this.domicilioEnEdicion.set(null);
      this.mostrarFormDomicilio.set(true);
      return;
    }
    const domicilio = this.persona()?.domicilios?.find((d) => d.idDomicilio === idDomicilio);
    if (domicilio) this.editarDomicilio(domicilio);
  }

  private descripcionDomicilio(): string {
    const tipo = this.domicilioEnEdicion() ? 'Edición de domicilio' : 'Domicilio nuevo';
    return `${tipo} · ${this.nombre() || 'expediente'}`;
  }

  empezarDeCeroDomicilio(): void {
    void this.borradorDomicilio.descartar(() => {
      const enEdicion = this.domicilioEnEdicion();
      const formulario = this.formDomicilio();
      if (enEdicion) formulario?.cargar(enEdicion);
      else formulario?.reiniciar();
    });
  }

  nombre(): string {
    return this.persona() ? nombreCompleto(this.persona()!) : '';
  }

  /** Edad del backend o calculada aquí (RF-GEN-008: siempre visible). */
  edad(): number | null {
    const p = this.persona();
    return p ? (p.edad ?? calcularEdad(p.fechaNacimiento)) : null;
  }

  datosGenerales(): { etiqueta: string; valor?: string | number | null }[] {
    const p = this.persona();
    if (!p) return [];
    return [
      { etiqueta: 'Nombre(s)', valor: p.primerNombre },
      { etiqueta: 'Apellido paterno', valor: p.apellidoPaterno },
      { etiqueta: 'Apellido materno', valor: p.apellidoMaterno },
      { etiqueta: 'Fecha de nacimiento', valor: p.fechaNacimiento?.slice(0, 10) },
      { etiqueta: 'Edad (calculada)', valor: this.edad() },
      { etiqueta: 'CURP', valor: p.curp },
      { etiqueta: 'Alias', valor: p.alias },
      { etiqueta: 'Género', valor: p.genero },
      { etiqueta: 'Estado civil', valor: p.estadoCivil },
      { etiqueta: 'Nivel educativo', valor: p.nivelEducativo },
      { etiqueta: 'Ocupación', valor: p.ocupacion },
      { etiqueta: 'Nacionalidad', valor: p.nacionalidad },
      { etiqueta: 'Estado de nacimiento', valor: p.estadoNacimiento },
      { etiqueta: 'Teléfono', valor: p.numeroTelefono },
    ];
  }

  alEditar(actualizada: Persona): void {
    this.editando.set(false);
    this.persona.update((actual) => (actual ? { ...actual, ...actualizada } : actual));
  }

  alNavegarPestanas(evento: KeyboardEvent, indice: number): void {
    let destino = indice;

    if (evento.key === 'ArrowRight') destino = (indice + 1) % this.pestanas.length;
    else if (evento.key === 'ArrowLeft')
      destino = (indice - 1 + this.pestanas.length) % this.pestanas.length;
    else if (evento.key === 'Home') destino = 0;
    else if (evento.key === 'End') destino = this.pestanas.length - 1;
    else return;

    evento.preventDefault();
    this.pestana.set(this.pestanas[destino].clave);
    const lista = (evento.currentTarget as HTMLElement).parentElement;
    lista?.querySelectorAll<HTMLButtonElement>('[role="tab"]').item(destino).focus();
  }

  alternarFormDomicilio(): void {
    // Lo último tecleado queda en el borrador antes de cerrar (Esc/clic fuera).
    if (this.mostrarFormDomicilio()) this.borradorDomicilio.revisar();
    this.mostrarFormDomicilio.update((visible) => !visible);
    if (!this.mostrarFormDomicilio()) this.domicilioEnEdicion.set(null);
    this.errorDomicilio.set(null);
  }

  /** Abre el modal precargado con un domicilio ya guardado. */
  editarDomicilio(domicilio: Domicilio): void {
    this.domicilioEnEdicion.set(domicilio);
    this.mostrarFormDomicilio.set(true);
    this.errorDomicilio.set(null);
  }

  /** Alta o edición de domicilio desde el expediente usando el formulario compartido. */
  async guardarDomicilio(
    formulario: DomicilioFormComponent,
    formularioAngular: NgForm,
    evento: SubmitEvent,
  ): Promise<void> {
    const errorValidacion = validarFormulario(formularioAngular, evento);
    if (errorValidacion) {
      this.errorDomicilio.set(null);
      this.toast.error(errorValidacion);
      return;
    }
    this.guardandoDomicilio.set(true);
    this.errorDomicilio.set(null);
    const enEdicion = this.domicilioEnEdicion();
    const id = this.idPersona();
    try {
      // Sin conexión (o si se cae a la mitad) queda en la cola y se envía solo (P17).
      const resultado = await this.pendientes.enviar({
        formulario: 'domicilio',
        contexto: `${id}:${enEdicion?.idDomicilio ?? 'nuevo'}`,
        descripcion: this.descripcionDomicilio(),
        ruta: `/personas/${id}?pestana=domicilios`,
        datos: this.borradorDomicilio.capturar(),
        pasos: [
          enEdicion?.idDomicilio
            ? {
                metodo: 'PATCH',
                url: `/api/v1/personas/${id}/domicilios/${enEdicion.idDomicilio}`,
                cuerpo: { ...formulario.domicilio },
              }
            : {
                metodo: 'POST',
                url: `/api/v1/personas/${id}/domicilios`,
                cuerpo: { ...formulario.domicilio },
              },
        ],
      });
      avisarResultado(
        this.toast,
        resultado,
        'el domicilio',
        enEdicion ? 'Domicilio actualizado.' : 'Domicilio agregado.',
      );
      await this.borradorDomicilio.terminar();
      this.mostrarFormDomicilio.set(false);
      this.domicilioEnEdicion.set(null);
      formulario.reiniciar();
      if (resultado.enviado) await this.cargar(id);
    } catch (err) {
      this.toast.error(presentarErrorFormulario(formularioAngular, evento, err));
    } finally {
      this.guardandoDomicilio.set(false);
    }
  }

  private async cargar(id: string): Promise<void> {
    this.error.set(null);
    try {
      this.persona.set(await this.api.get<PersonaDetalle>(`/api/v1/personas/${id}`));
    } catch (err) {
      this.error.set(mensajeDe(err));
    }
  }
}
