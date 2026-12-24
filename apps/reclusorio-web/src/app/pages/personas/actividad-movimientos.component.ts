import {
  ChangeDetectionStrategy,
  Component,
  effect,
  inject,
  input,
  OnInit,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule, NgForm } from '@angular/forms';
import { ApiService } from '../../core/api.service';
import { CatalogosService } from '../../core/catalogos.service';
import { ToastService } from '../../core/toast.service';
import { PermisoDirective } from '../../core/permiso.directive';
import { ArchivosPanelComponent } from '../../shared/archivos-panel.component';
import { ArchivosCapturaComponent } from '../../shared/archivos-captura.component';
import { SelectorFechaComponent } from '../../shared/selector-fecha.component';
import { SelectBuscableComponent, aOpciones } from '../../shared/select-buscable.component';
import { Movimiento, ValorCatalogo } from '../../core/models';
import { mensajeDe } from '../../core/problem';
import { RevisionRegistroComponent } from '../../shared/revision-registro.component';
import { ModalFormulario } from '../../shared/modal-formulario/modal-formulario';
import { IconoComponent } from '../../shared/icono.component';
import { AvisoBorradorComponent } from '../../shared/aviso-borrador.component';
import { PendientesAvisoComponent } from '../../shared/pendientes-aviso.component';
import { autoguardado } from '../../core/sin-conexion/autoguardado';
import { PendientesService } from '../../core/sin-conexion/pendientes.service';
import { avisarResultado, idCreado } from '../../core/sin-conexion/avisos';
import {
  fechaParaApi,
  presentarErrorFormulario,
  validarFormulario,
} from '../../core/validacion-formulario';

/** Movimientos internos/externos de la persona (RF-MOV-001..005). */
@Component({
  selector: 'rw-actividad-movimientos',
  standalone: true,
  imports: [
    DatePipe,
    FormsModule,
    PermisoDirective,
    ArchivosPanelComponent,
    ArchivosCapturaComponent,
    SelectorFechaComponent,
    SelectBuscableComponent,
    RevisionRegistroComponent,
    ModalFormulario,
    IconoComponent,
    AvisoBorradorComponent,
    PendientesAvisoComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './actividad-movimientos.component.html',
})
export class ActividadMovimientosComponent implements OnInit {
  /** Adapta valores de catálogo a opciones del select buscable. */
  readonly aOpciones = aOpciones;

  private readonly api = inject(ApiService);
  private readonly catalogos = inject(CatalogosService);
  private readonly toast = inject(ToastService);
  private readonly pendientes = inject(PendientesService);

  readonly idPersona = input.required<string>();
  /** Para la descripción del borrador / envío pendiente (P17). */
  readonly nombrePersona = input('');

  readonly registros = signal<Movimiento[]>([]);
  readonly cargando = signal(false);
  readonly guardando = signal(false);
  readonly error = signal<string | null>(null);
  readonly errorForm = signal<string | null>(null);
  readonly mostrarForm = signal(false);
  readonly expandido = signal<string | null>(null);
  /** Registro completo del renglón expandido (GET por id); la fila es el respaldo. */
  readonly detalle = signal<Movimiento | null>(null);

  readonly tipos = signal<ValorCatalogo[]>([]);
  readonly motivos = signal<ValorCatalogo[]>([]);
  readonly centros = signal<ValorCatalogo[]>([]);
  mapaTipos = new Map<string, string>();
  mapaMotivos = new Map<string, string>();
  mapaCentros = new Map<string, string>();

  forma: Record<string, string> = {
    idTipoMovimiento: '',
    idMotivoMovimiento: '',
    fecha: '',
    idCentroOrigen: '',
    idCentroDestino: '',
    ubicacion: '',
  };

  /** Lo capturado se guarda solo en el equipo; si se va el internet no se pierde (P17). */
  readonly borrador = autoguardado({
    formulario: 'movimiento',
    contexto: () => this.idPersona(),
    activo: () => this.mostrarForm(),
    capturar: () => ({ forma: this.forma }),
    aplicar: (datos: { forma: Record<string, string> }) => {
      this.forma = { ...this.forma, ...datos.forma };
    },
    descripcion: () => this.descripcionEnvio(),
    abrir: () => this.alternarForm(),
    ruta: () => `/personas/${this.idPersona()}?pestana=movimientos`,
  });

  constructor() {
    // Un registro capturado sin conexión ya subió: se refresca la lista.
    effect(() => {
      const envio = this.pendientes.ultimoEnvio();
      if (envio?.formulario === 'movimiento' && envio.contexto === untracked(this.idPersona)) {
        void this.cargar();
      }
    });
  }

  private descripcionEnvio(): string {
    return `Movimiento · ${this.nombrePersona() || 'expediente'}`;
  }

  ngOnInit(): void {
    void this.cargarCatalogos();
    void this.cargar();
    // Al volver al expediente con una captura a medias, se reabre tal cual.
    void this.borrador.abrirSiHay();
  }

  empezarDeCero(): void {
    void this.borrador.descartar(() => this.limpiarCaptura());
  }

  nombre(mapa: Map<string, string>, id: string): string {
    return mapa.get(id) ?? '…';
  }

  alternarExpandido(id: string): void {
    const nuevo = this.expandido() === id ? null : id;
    this.expandido.set(nuevo);
    this.detalle.set(null);
    if (nuevo) void this.cargarDetalle(nuevo);
  }

  /** Trae el registro completo para el detalle expandido. */
  private async cargarDetalle(id: string): Promise<void> {
    try {
      this.detalle.set(await this.api.get<Movimiento>(`/api/v1/movimientos/${id}`));
    } catch {
      // si el detalle falla, el expandido muestra los datos ya cargados en la fila
    }
  }

  /**
   * Abre/cierra la captura. Cerrar no borra el borrador (el modal también se
   * cierra con Esc o un clic fuera): al reabrir se recupera lo capturado.
   */
  alternarForm(): void {
    const abrir = !this.mostrarForm();
    if (!abrir) this.borrador.revisar(); // lo último tecleado, antes de limpiar
    this.mostrarForm.set(abrir);
    this.limpiarCaptura();
    if (abrir) void this.borrador.iniciar();
  }

  /** Deja el formulario en blanco para la siguiente captura. */
  private limpiarCaptura(): void {
    this.forma = {
      idTipoMovimiento: '',
      idMotivoMovimiento: '',
      fecha: '',
      idCentroOrigen: '',
      idCentroDestino: '',
      ubicacion: '',
    };
    this.archivosCaptura()?.limpiar();
    this.errorForm.set(null);
  }

  /** Archivos elegidos durante la captura (carga integrada, req. 11/08/2026). */
  private readonly archivosCaptura = viewChild<ArchivosCapturaComponent>('archivosCaptura');

  async crear(formulario: NgForm, evento: SubmitEvent): Promise<void> {
    const errorValidacion = validarFormulario(formulario, evento);
    if (errorValidacion) {
      this.errorForm.set(null);
      this.toast.error(errorValidacion);
      return;
    }
    this.guardando.set(true);
    this.errorForm.set(null);
    try {
      // Sin conexión (o si se cae a la mitad) queda en la cola y se envía solo (P17).
      const resultado = await this.pendientes.enviar({
        formulario: 'movimiento',
        contexto: this.idPersona(),
        descripcion: this.descripcionEnvio(),
        ruta: `/personas/${this.idPersona()}?pestana=movimientos`,
        datos: this.borrador.capturar(),
        pasos: [
          {
            metodo: 'POST',
            url: `/api/v1/personas/${this.idPersona()}/movimientos`,
            cuerpo: {
              ...this.forma,
              fecha: fechaParaApi(this.forma['fecha']),
            },
          },
        ],
      });
      const idMovimiento = idCreado(resultado, 'idMovimiento');
      if (idMovimiento) await this.archivosCaptura()?.subirA('idMovimiento', idMovimiento);
      avisarResultado(
        this.toast,
        resultado,
        'el movimiento',
        'Movimiento registrado.',
        this.archivosCaptura()?.seleccionados().length ?? 0,
      );
      await this.borrador.terminar();
      this.mostrarForm.set(false);
      this.limpiarCaptura();
      if (resultado.enviado) await this.cargar();
    } catch (err) {
      this.toast.error(presentarErrorFormulario(formulario, evento, err));
    } finally {
      this.guardando.set(false);
    }
  }

  private async cargarCatalogos(): Promise<void> {
    try {
      const [tipos, motivos, centros] = await Promise.all([
        this.catalogos.valores('tipo_movimientos'),
        this.catalogos.valores('motivo_movimiento'),
        this.catalogos.valores('centros'),
      ]);
      this.tipos.set(tipos);
      this.motivos.set(motivos);
      this.centros.set(centros);
      this.mapaTipos = new Map(tipos.map((v) => [v.id, v.nombre]));
      this.mapaMotivos = new Map(motivos.map((v) => [v.id, v.nombre]));
      this.mapaCentros = new Map(centros.map((v) => [v.id, v.nombre]));
    } catch (err) {
      this.error.set(mensajeDe(err));
    }
  }

  private async cargar(): Promise<void> {
    this.cargando.set(true);
    try {
      this.registros.set(
        await this.api.get<Movimiento[]>(`/api/v1/personas/${this.idPersona()}/movimientos`),
      );
    } catch (err) {
      this.error.set(mensajeDe(err));
    } finally {
      this.cargando.set(false);
    }
  }
}
