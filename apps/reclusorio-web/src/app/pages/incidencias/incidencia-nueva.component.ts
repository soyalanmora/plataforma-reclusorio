import {
  ChangeDetectionStrategy,
  Component,
  inject,
  input,
  OnInit,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { FormsModule, NgForm } from '@angular/forms';
import { SelectorFechaComponent } from '../../shared/selector-fecha.component';
import { SelectBuscableComponent, aOpciones } from '../../shared/select-buscable.component';
import { ElementoPickerComponent, nombreElemento } from '../../shared/elemento-picker.component';
import { ElementoCardComponent } from '../../shared/elemento-card.component';
import { ArchivosCapturaComponent } from '../../shared/archivos-captura.component';
import { PermisoDirective } from '../../core/permiso.directive';
import { ApiService } from '../../core/api.service';
import { CatalogosService } from '../../core/catalogos.service';
import { ToastService } from '../../core/toast.service';
import { Elemento, Incidencia, Paginado, Persona, ValorCatalogo } from '../../core/models';
import { nombreCompleto } from '../personas/personas-list.component';
import { mensajeDe } from '../../core/problem';
import {
  fechaParaApi,
  presentarErrorFormulario,
  validarFormulario,
} from '../../core/validacion-formulario';
import { IconoComponent } from '../../shared/icono.component';
import { AvisoBorradorComponent } from '../../shared/aviso-borrador.component';
import { autoguardado } from '../../core/sin-conexion/autoguardado';
import { PendientesService } from '../../core/sin-conexion/pendientes.service';
import { avisarResultado, idCreado } from '../../core/sin-conexion/avisos';

/**
 * Alta de incidencia (RF-INC-001/002/006/007): válida sin personas. Personas,
 * autoridades de apoyo, elementos y archivos pueden capturarse AQUÍ MISMO;
 * se asocian/suben en cuanto se crea el registro.
 */
@Component({
  selector: 'rw-incidencia-nueva',
  standalone: true,
  imports: [
    RouterLink,
    FormsModule,
    SelectorFechaComponent,
    SelectBuscableComponent,
    ElementoPickerComponent,
    ElementoCardComponent,
    ArchivosCapturaComponent,
    IconoComponent,
    PermisoDirective,
    AvisoBorradorComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './incidencia-nueva.component.html',
})
export class IncidenciaNuevaComponent implements OnInit {
  /** Adapta valores de catálogo a opciones del select buscable. */
  readonly aOpciones = aOpciones;

  private readonly api = inject(ApiService);
  private readonly catalogos = inject(CatalogosService);
  private readonly toast = inject(ToastService);
  private readonly router = inject(Router);
  private readonly pendientes = inject(PendientesService);

  readonly enModal = input(false);
  readonly idFormulario = input('formulario-incidencia');
  readonly mostrarAcciones = input(true);
  readonly guardada = output<Incidencia>();
  /** Sin conexión: quedó en la cola de envíos y se mandará sola (P17). */
  readonly encolada = output<void>();

  readonly centros = signal<ValorCatalogo[]>([]);
  readonly tipos = signal<ValorCatalogo[]>([]);
  readonly autoridades = signal<ValorCatalogo[]>([]);
  readonly guardando = signal(false);
  readonly error = signal<string | null>(null);
  /** Elementos elegidos durante la captura; se asocian al crear (RF-INC-005/007). */
  readonly elementosCaptura = signal<{ elemento: Elemento; primerRespondiente: boolean }[]>([]);
  /** Personas elegidas durante la captura; se asocian al crear (RF-INC-003). */
  readonly personasCaptura = signal<Persona[]>([]);
  readonly candidatasPersonas = signal<Persona[]>([]);
  /** Autoridades de apoyo elegidas durante la captura (RF-INC-004). */
  readonly autoridadesCaptura = signal<ValorCatalogo[]>([]);

  /** Archivos elegidos durante la captura; se suben al crear (RF-INC-009). */
  private readonly archivosCaptura = viewChild<ArchivosCapturaComponent>('archivosCaptura');

  marcarPrimerRespondiente = false;
  textoPersona = '';
  autoridadSeleccionada = '';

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
    formulario: 'incidencia-nueva',
    contexto: () => 'nueva',
    activo: () => true,
    capturar: () => ({
      forma: this.forma,
      elementos: this.elementosCaptura(),
      personas: this.personasCaptura(),
      autoridades: this.autoridadesCaptura(),
    }),
    aplicar: (datos: {
      forma: Record<string, string>;
      elementos?: { elemento: Elemento; primerRespondiente: boolean }[];
      personas?: Persona[];
      autoridades?: ValorCatalogo[];
    }) => {
      this.forma = { ...this.forma, ...datos.forma };
      this.elementosCaptura.set(datos.elementos ?? []);
      this.personasCaptura.set(datos.personas ?? []);
      this.autoridadesCaptura.set(datos.autoridades ?? []);
    },
    descripcion: () => this.descripcionEnvio(),
    ruta: () => '/incidencias/nueva',
  });

  private descripcionEnvio(): string {
    const texto = (this.forma['descripcion'] ?? '').trim();
    return `Incidencia nueva · ${texto ? texto.slice(0, 60) : 'sin descripción'}`;
  }

  empezarDeCero(): void {
    void this.borrador.descartar(() => {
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
      this.personasCaptura.set([]);
      this.autoridadesCaptura.set([]);
      this.candidatasPersonas.set([]);
      this.archivosCaptura()?.limpiar();
    });
  }

  ngOnInit(): void {
    void this.borrador.iniciar();
    void this.catalogos
      .valores('centros')
      .then((v) => this.centros.set(v))
      .catch(() => undefined);
    void this.catalogos
      .valores('tipo_incidencia')
      .then((v) => this.tipos.set(v))
      .catch(() => undefined);
    void this.catalogos
      .valores('autoridad')
      .then((v) => this.autoridades.set(v))
      .catch(() => undefined);
  }

  /** Busca personas por nombre/alias o CURP exacta para asociarlas en la captura. */
  async buscarPersonas(): Promise<void> {
    const texto = this.textoPersona.trim();
    if (!texto) return;
    try {
      const esCurp = /^[A-Z0-9]{18}$/i.test(texto);
      const pagina = await this.api.get<Paginado<Persona>>('/api/v1/personas', {
        buscar: esCurp ? undefined : texto,
        curp: esCurp ? texto : undefined,
        page: 1,
        limit: 5,
      });
      this.candidatasPersonas.set(pagina.items);
    } catch (err) {
      this.toast.error(mensajeDe(err));
    }
  }

  agregarPersonaCaptura(p: Persona): void {
    if (this.personasCaptura().some((x) => x.idPersona === p.idPersona)) {
      this.toast.error('Esa persona ya está en la lista de la captura.');
      return;
    }
    this.personasCaptura.update((lista) => [...lista, p]);
    this.candidatasPersonas.set([]);
    this.textoPersona = '';
  }

  quitarPersonaCaptura(idPersona: string): void {
    this.personasCaptura.update((lista) => lista.filter((p) => p.idPersona !== idPersona));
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
      { elemento, primerRespondiente: this.marcarPrimerRespondiente },
    ]);
    this.marcarPrimerRespondiente = false;
  }

  quitarElementoCaptura(idElemento: string): void {
    this.elementosCaptura.update((lista) =>
      lista.filter((e) => e.elemento.idElemento !== idElemento),
    );
  }

  async crear(formulario: NgForm, evento: SubmitEvent): Promise<void> {
    const errorValidacion = validarFormulario(formulario, evento);
    if (errorValidacion) {
      this.error.set(null);
      this.toast.error(errorValidacion);
      return;
    }
    this.guardando.set(true);
    this.error.set(null);
    try {
      // Sin conexión (o si se cae a la mitad) queda en la cola y se envía sola (P17).
      const resultado = await this.pendientes.enviar({
        formulario: 'incidencia-nueva',
        contexto: 'nueva',
        descripcion: this.descripcionEnvio(),
        ruta: '/incidencias/nueva',
        datos: this.borrador.capturar(),
        pasos: [
          {
            metodo: 'POST',
            url: '/api/v1/incidencias',
            cuerpo: { ...this.forma, fecha: fechaParaApi(this.forma['fecha']) },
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
          ...this.personasCaptura().map((persona) => ({
            metodo: 'POST' as const,
            url: '/api/v1/incidencias/{{0.idIncidencia}}/personas',
            cuerpo: { idPersona: persona.idPersona },
            opcional: true,
            etiqueta: `la persona «${nombreCompleto(persona)}»`,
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
      if (!resultado.enviado) {
        this.encolada.emit();
        if (!this.enModal()) await this.router.navigate(['/incidencias']);
        return;
      }
      const incidencia = resultado.resultados[0] as unknown as Incidencia;
      if (this.enModal()) this.guardada.emit(incidencia);
      else await this.router.navigate(['/incidencias', incidencia.idIncidencia]);
    } catch (err) {
      this.toast.error(presentarErrorFormulario(formulario, evento, err));
    } finally {
      this.guardando.set(false);
    }
  }
}
