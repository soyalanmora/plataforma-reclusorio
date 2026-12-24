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
import { ElementoPickerComponent, nombreElemento } from '../../shared/elemento-picker.component';
import { ElementoCardComponent } from '../../shared/elemento-card.component';
import { Elemento, Traslado, ValorCatalogo } from '../../core/models';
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

/** Traslados (RF-TRA-001..007) con elementos participantes (RF-TRA-006). */
@Component({
  selector: 'rw-actividad-traslados',
  standalone: true,
  imports: [
    DatePipe,
    FormsModule,
    PermisoDirective,
    ArchivosPanelComponent,
    ArchivosCapturaComponent,
    ElementoPickerComponent,
    ElementoCardComponent,
    SelectorFechaComponent,
    SelectBuscableComponent,
    RevisionRegistroComponent,
    ModalFormulario,
    IconoComponent,
    AvisoBorradorComponent,
    PendientesAvisoComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './actividad-traslados.component.html',
})
export class ActividadTrasladosComponent implements OnInit {
  /** Adapta valores de catálogo a opciones del select buscable. */
  readonly aOpciones = aOpciones;

  private readonly api = inject(ApiService);
  private readonly catalogos = inject(CatalogosService);
  private readonly toast = inject(ToastService);
  private readonly pendientes = inject(PendientesService);

  readonly idPersona = input.required<string>();
  /** Para la descripción del borrador / envío pendiente (P17). */
  readonly nombrePersona = input('');
  /** Centro donde está la persona ahora; precarga el origen del traslado. */
  readonly idCentroActual = input<string | null>(null);

  readonly registros = signal<Traslado[]>([]);
  readonly cargando = signal(false);
  readonly guardando = signal(false);
  readonly error = signal<string | null>(null);
  readonly errorForm = signal<string | null>(null);
  readonly mostrarForm = signal(false);
  readonly expandido = signal<string | null>(null);
  readonly elementosAsociados = signal<Elemento[]>([]);
  /** Elementos elegidos durante la captura; se asocian al crear (RF-TRA-006). */
  readonly elementosCaptura = signal<Elemento[]>([]);

  readonly tipos = signal<ValorCatalogo[]>([]);
  readonly centros = signal<ValorCatalogo[]>([]);
  readonly destinos = signal<ValorCatalogo[]>([]);
  readonly estatus = signal<ValorCatalogo[]>([]);
  mapaTipos = new Map<string, string>();
  mapaCentros = new Map<string, string>();
  mapaDestinos = new Map<string, string>();
  mapaEstatus = new Map<string, string>();

  nombreDeElemento = nombreElemento;

  forma: Record<string, string> = {
    fecha: '',
    idTipoTraslado: '',
    idCentroOrigen: '',
    idDestinoTraslado: '',
    idEstatusTraslado: '',
    descripcion: '',
    unidades: '',
    observaciones: '',
  };

  /** Lo capturado se guarda solo en el equipo; si se va el internet no se pierde (P17). */
  readonly borrador = autoguardado({
    formulario: 'traslado',
    contexto: () => this.idPersona(),
    activo: () => this.mostrarForm(),
    capturar: () => ({ forma: this.forma, elementos: this.elementosCaptura() }),
    aplicar: (datos: { forma: Record<string, string>; elementos?: Elemento[] }) => {
      this.forma = { ...this.forma, ...datos.forma };
      this.elementosCaptura.set(datos.elementos ?? []);
    },
    descripcion: () => this.descripcionEnvio(),
    abrir: () => this.alternarForm(),
    ruta: () => `/personas/${this.idPersona()}?pestana=traslados`,
  });

  constructor() {
    // Un registro capturado sin conexión ya subió: se refresca la lista.
    effect(() => {
      const envio = this.pendientes.ultimoEnvio();
      if (envio?.formulario === 'traslado' && envio.contexto === untracked(this.idPersona)) {
        void this.cargar();
      }
    });
  }

  private descripcionEnvio(): string {
    return `Traslado · ${this.nombrePersona() || 'expediente'}`;
  }

  ngOnInit(): void {
    this.forma['idCentroOrigen'] = this.idCentroActual() ?? '';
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
    this.elementosAsociados.set([]);
    if (nuevo) void this.cargarElementos(nuevo);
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
      fecha: '',
      idTipoTraslado: '',
      idCentroOrigen: this.idCentroActual() ?? '',
      idDestinoTraslado: '',
      idEstatusTraslado: '',
      descripcion: '',
      unidades: '',
      observaciones: '',
    };
    this.archivosCaptura()?.limpiar();
    this.elementosCaptura.set([]);
    this.errorForm.set(null);
  }

  agregarElementoCaptura(elemento: Elemento): void {
    if (this.elementosCaptura().some((e) => e.idElemento === elemento.idElemento)) {
      this.toast.error('Ese elemento ya está en la lista de la captura.');
      return;
    }
    this.elementosCaptura.update((lista) => [...lista, elemento]);
  }

  quitarElementoCaptura(idElemento: string): void {
    this.elementosCaptura.update((lista) => lista.filter((e) => e.idElemento !== idElemento));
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
        formulario: 'traslado',
        contexto: this.idPersona(),
        descripcion: this.descripcionEnvio(),
        ruta: `/personas/${this.idPersona()}?pestana=traslados`,
        datos: this.borrador.capturar(),
        pasos: [
          {
            metodo: 'POST',
            url: `/api/v1/personas/${this.idPersona()}/traslados`,
            cuerpo: {
              ...this.forma,
              fecha: fechaParaApi(this.forma['fecha']),
            },
          },
          ...this.elementosCaptura().map((elemento) => ({
            metodo: 'POST' as const,
            url: '/api/v1/traslados/{{0.idTraslado}}/elementos',
            cuerpo: { idElemento: elemento.idElemento },
            opcional: true,
            etiqueta: `el elemento «${nombreElemento(elemento)}»`,
          })),
        ],
      });
      const idTraslado = idCreado(resultado, 'idTraslado');
      if (idTraslado) await this.archivosCaptura()?.subirA('idTraslado', idTraslado);
      avisarResultado(
        this.toast,
        resultado,
        'el traslado',
        'Traslado registrado.',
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

  async asociarElemento(idTraslado: string, elemento: Elemento): Promise<void> {
    try {
      await this.api.post(`/api/v1/traslados/${idTraslado}/elementos`, {
        idElemento: elemento.idElemento,
      });
      this.toast.ok('Elemento asociado al traslado.');
      await this.cargarElementos(idTraslado);
    } catch (err) {
      this.toast.error(mensajeDe(err));
    }
  }

  private async cargarElementos(idTraslado: string): Promise<void> {
    try {
      const detalle = await this.api.get<Traslado>(`/api/v1/traslados/${idTraslado}`);
      const elementos = await Promise.all(
        (detalle.elementos ?? []).map((id) => this.api.get<Elemento>(`/api/v1/elementos/${id}`)),
      );
      this.elementosAsociados.set(elementos);
    } catch {
      // sin permiso elementos:consultar solo se omiten los nombres
    }
  }

  private async cargarCatalogos(): Promise<void> {
    try {
      const [tipos, centros, destinos, estatus] = await Promise.all([
        this.catalogos.valores('tipo_traslado'),
        this.catalogos.valores('centros'),
        this.catalogos.valores('destino_traslado'),
        this.catalogos.valores('estatus_traslado'),
      ]);
      this.tipos.set(tipos);
      this.centros.set(centros);
      this.destinos.set(destinos);
      this.estatus.set(estatus);
      this.mapaTipos = new Map(tipos.map((v) => [v.id, v.nombre]));
      this.mapaCentros = new Map(centros.map((v) => [v.id, v.nombre]));
      this.mapaDestinos = new Map(destinos.map((v) => [v.id, v.nombre]));
      this.mapaEstatus = new Map(estatus.map((v) => [v.id, v.nombre]));
    } catch (err) {
      this.error.set(mensajeDe(err));
    }
  }

  private async cargar(): Promise<void> {
    this.cargando.set(true);
    try {
      this.registros.set(
        await this.api.get<Traslado[]>(`/api/v1/personas/${this.idPersona()}/traslados`),
      );
    } catch (err) {
      this.error.set(mensajeDe(err));
    } finally {
      this.cargando.set(false);
    }
  }
}
