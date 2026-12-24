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
import { RouterLink } from '@angular/router';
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
import {
  Elemento,
  Incidencia,
  IncidenciaDetalle,
  Paginado,
  Persona,
  ValorCatalogo,
} from '../../core/models';
import { nombreCompleto } from './personas-list.component';
import { mensajeDe } from '../../core/problem';
import { RevisionRegistroComponent } from '../../shared/revision-registro.component';
import { ModalFormulario } from '../../shared/modal-formulario/modal-formulario';
import { IconoComponent } from '../../shared/icono.component';
import { AvisoBorradorComponent } from '../../shared/aviso-borrador.component';
import { PendientesAvisoComponent } from '../../shared/pendientes-aviso.component';
import { autoguardado } from '../../core/sin-conexion/autoguardado';
import { PendientesService } from '../../core/sin-conexion/pendientes.service';
import { avisarResultado, idCreado } from '../../core/sin-conexion/avisos';
import { ResumenPipe } from '../../shared/resumen.pipe';
import {
  fechaParaApi,
  presentarErrorFormulario,
  validarFormulario,
} from '../../core/validacion-formulario';

/**
 * Tab de incidencias del expediente: incidencias donde la persona está
 * asociada (RF-INC-003), con elementos participantes consultables y
 * asociables desde aquí (RF-INC-005/007), igual que en audiencias/traslados.
 * También permite REGISTRAR una incidencia desde aquí (permiso
 * incidencias:crear): al crearla, la persona del expediente queda asociada
 * automáticamente (RF-INC-003) y los elementos elegidos se asocian de una vez.
 */
@Component({
  selector: 'rw-actividad-incidencias',
  standalone: true,
  imports: [
    DatePipe,
    RouterLink,
    FormsModule,
    PermisoDirective,
    ArchivosPanelComponent,
    ArchivosCapturaComponent,
    SelectorFechaComponent,
    SelectBuscableComponent,
    ElementoPickerComponent,
    ElementoCardComponent,
    RevisionRegistroComponent,
    ModalFormulario,
    ResumenPipe,
    IconoComponent,
    AvisoBorradorComponent,
    PendientesAvisoComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './actividad-incidencias.component.html',
})
export class ActividadIncidenciasComponent implements OnInit {
  /** Adapta valores de catálogo a opciones del select buscable. */
  readonly aOpciones = aOpciones;

  private readonly api = inject(ApiService);
  private readonly catalogos = inject(CatalogosService);
  private readonly toast = inject(ToastService);
  private readonly pendientes = inject(PendientesService);

  readonly idPersona = input.required<string>();
  /** Para la descripción del borrador / envío pendiente (P17). */
  readonly nombrePersona = input('');

  readonly registros = signal<Incidencia[]>([]);
  readonly cargando = signal(false);
  readonly guardando = signal(false);
  readonly error = signal<string | null>(null);
  readonly errorForm = signal<string | null>(null);
  readonly mostrarForm = signal(false);
  readonly expandido = signal<string | null>(null);
  /** Detalle completo de la incidencia expandida (GET por id); la fila es el respaldo. */
  readonly detalle = signal<IncidenciaDetalle | null>(null);
  /** Personas asociadas al detalle expandido, con nombre resuelto (nunca UUIDs). */
  readonly personasAsociadas = signal<Persona[]>([]);
  readonly elementosAsociados = signal<{ elemento: Elemento; primerRespondiente: boolean }[]>([]);
  /** Elementos elegidos durante la captura; se asocian al crear (RF-INC-005/007). */
  readonly elementosCaptura = signal<{ elemento: Elemento; primerRespondiente: boolean }[]>([]);

  readonly centros = signal<ValorCatalogo[]>([]);
  readonly tipos = signal<ValorCatalogo[]>([]);
  readonly autoridades = signal<ValorCatalogo[]>([]);
  /** Autoridades de apoyo elegidas durante la captura (RF-INC-004). */
  readonly autoridadesCaptura = signal<ValorCatalogo[]>([]);

  /** Archivos elegidos durante la captura; se suben al crear (RF-INC-009). */
  private readonly archivosCaptura = viewChild<ArchivosCapturaComponent>('archivosCaptura');

  marcarPrimerRespondiente = false;
  marcarPrimerRespondienteCaptura = false;
  autoridadSeleccionada = '';

  mapaTipos = new Map<string, string>();
  mapaCentros = new Map<string, string>();
  private mapaAutoridades = new Map<string, string>();

  nombreDePersona = nombreCompleto;

  forma: Record<string, string> = {
    idCentroPenitenciario: '',
    idTipoIncidencia: '',
    fecha: '',
    descripcion: '',
    iph: '',
    primerRespondiente: '',
    narrativa: '',
  };

  /** Lo capturado se guarda solo en el equipo; si se va el internet no se pierde (P17). */
  readonly borrador = autoguardado({
    formulario: 'incidencia-expediente',
    contexto: () => this.idPersona(),
    activo: () => this.mostrarForm(),
    capturar: () => ({
      forma: this.forma,
      elementos: this.elementosCaptura(),
      autoridades: this.autoridadesCaptura(),
    }),
    aplicar: (datos: {
      forma: Record<string, string>;
      elementos?: { elemento: Elemento; primerRespondiente: boolean }[];
      autoridades?: ValorCatalogo[];
    }) => {
      this.forma = { ...this.forma, ...datos.forma };
      this.elementosCaptura.set(datos.elementos ?? []);
      this.autoridadesCaptura.set(datos.autoridades ?? []);
    },
    descripcion: () => this.descripcionEnvio(),
    abrir: () => this.alternarForm(),
    ruta: () => `/personas/${this.idPersona()}?pestana=incidencias`,
  });

  constructor() {
    // Un registro capturado sin conexión ya subió: se refresca la lista.
    effect(() => {
      const envio = this.pendientes.ultimoEnvio();
      if (
        envio?.formulario === 'incidencia-expediente' &&
        envio.contexto === untracked(this.idPersona)
      ) {
        void this.cargar();
      }
    });
  }

  private descripcionEnvio(): string {
    return `Incidencia · ${this.nombrePersona() || 'expediente'}`;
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

  nombreAutoridad(id: string): string {
    return this.mapaAutoridades.get(id) ?? '…';
  }

  alternarExpandido(id: string): void {
    const nuevo = this.expandido() === id ? null : id;
    this.expandido.set(nuevo);
    this.detalle.set(null);
    this.personasAsociadas.set([]);
    this.elementosAsociados.set([]);
    this.marcarPrimerRespondiente = false;
    if (nuevo) void this.cargarDetalle(nuevo);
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
      idCentroPenitenciario: '',
      idTipoIncidencia: '',
      fecha: '',
      descripcion: '',
      iph: '',
      primerRespondiente: '',
      narrativa: '',
    };
    this.elementosCaptura.set([]);
    this.autoridadesCaptura.set([]);
    this.autoridadSeleccionada = '';
    this.archivosCaptura()?.limpiar();
    this.marcarPrimerRespondienteCaptura = false;
    this.errorForm.set(null);
  }

  agregarAutoridadCaptura(): void {
    const elegida = this.autoridades().find((a) => a.id === this.autoridadSeleccionada);
    if (!elegida) return;
    if (this.autoridadesCaptura().some((a) => a.id === elegida.id)) {
      this.toast.error('Esa autoridad ya está en la lista de la captura.');
      return;
    }
    this.autoridadesCaptura.update((lista) => [...lista, elegida]);
    this.autoridadSeleccionada = '';
  }

  quitarAutoridadCaptura(id: string): void {
    this.autoridadesCaptura.update((lista) => lista.filter((a) => a.id !== id));
  }

  agregarElementoCaptura(elemento: Elemento): void {
    if (this.elementosCaptura().some((e) => e.elemento.idElemento === elemento.idElemento)) {
      this.toast.error('Ese elemento ya está en la lista de la captura.');
      return;
    }
    this.elementosCaptura.update((lista) => [
      ...lista,
      { elemento, primerRespondiente: this.marcarPrimerRespondienteCaptura },
    ]);
    this.marcarPrimerRespondienteCaptura = false;
  }

  quitarElementoCaptura(idElemento: string): void {
    this.elementosCaptura.update((lista) =>
      lista.filter((e) => e.elemento.idElemento !== idElemento),
    );
  }

  /**
   * RF-INC-001/003: crea la incidencia y asocia de inmediato a la persona del
   * expediente (para que aparezca en este tab) y a los elementos elegidos.
   */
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
      // Sin conexión (o si se cae a la mitad) queda en la cola y se envía sola (P17).
      const resultado = await this.pendientes.enviar({
        formulario: 'incidencia-expediente',
        contexto: this.idPersona(),
        descripcion: this.descripcionEnvio(),
        ruta: `/personas/${this.idPersona()}?pestana=incidencias`,
        datos: this.borrador.capturar(),
        pasos: [
          {
            metodo: 'POST',
            url: '/api/v1/incidencias',
            cuerpo: { ...this.forma, fecha: fechaParaApi(this.forma['fecha']) },
          },
          {
            metodo: 'POST',
            url: '/api/v1/incidencias/{{0.idIncidencia}}/personas',
            cuerpo: { idPersona: this.idPersona() },
            opcional: true,
            etiqueta: 'la persona del expediente (asóciala desde el módulo Incidencias)',
          },
          ...this.elementosCaptura().map(({ elemento, primerRespondiente }) => ({
            metodo: 'POST' as const,
            url: '/api/v1/incidencias/{{0.idIncidencia}}/elementos',
            cuerpo: {
              idElemento: elemento.idElemento,
              primerRespondiente: primerRespondiente || undefined,
            },
            opcional: true,
            etiqueta: `el elemento «${nombreElemento(elemento)}»`,
          })),
          ...this.autoridadesCaptura().map((autoridad) => ({
            metodo: 'POST' as const,
            url: '/api/v1/incidencias/{{0.idIncidencia}}/autoridades',
            cuerpo: { idAutoridad: autoridad.id },
            opcional: true,
            etiqueta: `la autoridad «${autoridad.nombre}»`,
          })),
        ],
      });
      const idIncidencia = idCreado(resultado, 'idIncidencia');
      if (idIncidencia) await this.archivosCaptura()?.subirA('idIncidencia', idIncidencia);
      avisarResultado(
        this.toast,
        resultado,
        'la incidencia',
        'Incidencia registrada.',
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

  async asociarElemento(idIncidencia: string, elemento: Elemento): Promise<void> {
    try {
      await this.api.post(`/api/v1/incidencias/${idIncidencia}/elementos`, {
        idElemento: elemento.idElemento,
        primerRespondiente: this.marcarPrimerRespondiente || undefined,
      });
      this.toast.ok('Elemento asociado a la incidencia.');
      this.marcarPrimerRespondiente = false;
      await this.cargarDetalle(idIncidencia);
    } catch (err) {
      this.toast.error(mensajeDe(err));
    }
  }

  /** Trae la incidencia completa con sus asociaciones para el detalle expandido. */
  private async cargarDetalle(idIncidencia: string): Promise<void> {
    let detalle: IncidenciaDetalle;
    try {
      detalle = await this.api.get<IncidenciaDetalle>(`/api/v1/incidencias/${idIncidencia}`);
      this.detalle.set(detalle);
    } catch {
      // si el detalle falla, el expandido muestra los datos ya cargados en la fila
      return;
    }
    try {
      const personas = await Promise.all(
        (detalle.personas ?? []).map((id) => this.api.get<Persona>(`/api/v1/personas/${id}`)),
      );
      this.personasAsociadas.set(personas);
    } catch {
      // sin permiso personas:consultar solo se muestra el conteo
    }
    try {
      const elementos = await Promise.all(
        (detalle.elementos ?? []).map(async (e) => ({
          elemento: await this.api.get<Elemento>(`/api/v1/elementos/${e.idElemento}`),
          primerRespondiente: e.primerRespondiente,
        })),
      );
      this.elementosAsociados.set(elementos);
    } catch {
      // sin permiso elementos:consultar solo se omiten los nombres
    }
  }

  private async cargarCatalogos(): Promise<void> {
    try {
      const [tipos, centros, autoridades] = await Promise.all([
        this.catalogos.valores('tipo_incidencia'),
        this.catalogos.valores('centros'),
        this.catalogos.valores('autoridad'),
      ]);
      this.tipos.set(tipos);
      this.centros.set(centros);
      this.autoridades.set(autoridades);
      this.mapaTipos = new Map(tipos.map((v) => [v.id, v.nombre]));
      this.mapaCentros = new Map(centros.map((v) => [v.id, v.nombre]));
      this.mapaAutoridades = new Map(autoridades.map((v) => [v.id, v.nombre]));
    } catch (err) {
      this.error.set(mensajeDe(err));
    }
  }

  private async cargar(): Promise<void> {
    this.cargando.set(true);
    try {
      const pagina = await this.api.get<Paginado<Incidencia>>('/api/v1/incidencias', {
        idPersona: this.idPersona(),
        page: 1,
        limit: 100,
      });
      this.registros.set(pagina.items);
    } catch (err) {
      this.error.set(mensajeDe(err));
    } finally {
      this.cargando.set(false);
    }
  }
}
