import {
  computed,
  ChangeDetectionStrategy,
  Component,
  inject,
  OnInit,
  signal,
} from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import { ApiService } from '../../core/api.service';
import { ToastService } from '../../core/toast.service';
import { PermisoDirective } from '../../core/permiso.directive';
import { PaginadorComponent } from '../../shared/paginador.component';
import { SelectBuscableComponent } from '../../shared/select-buscable.component';
import { CatalogosService } from '../../core/catalogos.service';
import { opcionesAdscripcion } from '../../shared/adscripcion-opciones';
import { ModalFormulario } from '../../shared/modal-formulario/modal-formulario';
import { Elemento, Paginado, ValorCatalogo } from '../../core/models';
import { mensajeDe } from '../../core/problem';
import { nombreElemento } from '../../shared/elemento-picker.component';
import { presentarErrorFormulario, validarFormulario } from '../../core/validacion-formulario';
import { IconoComponent } from '../../shared/icono.component';

/**
 * Padrón de elementos (RF-ELE-001..005 / RF-GEN-007): la BÚSQUEDA PREVIA es
 * obligatoria; el alta solo se habilita tras buscar y confirmar que ninguna
 * coincidencia corresponde (alta condicionada, RF-ELE-002).
 */
@Component({
  selector: 'rw-elementos',
  standalone: true,
  imports: [
    FormsModule,
    PermisoDirective,
    PaginadorComponent,
    SelectBuscableComponent,
    ModalFormulario,
    IconoComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './elementos.component.html',
})
export class ElementosComponent implements OnInit {
  private readonly api = inject(ApiService);
  private readonly toast = inject(ToastService);
  private readonly catalogos = inject(CatalogosService);

  readonly pagina = signal<Paginado<Elemento>>({
    items: [],
    total: 0,
    page: 1,
    limit: 10,
    totalPages: 0,
  });

  /** Filas fantasma para que la tabla SIEMPRE mida 10 filas por página. */
  readonly relleno = computed(() =>
    Array.from({ length: Math.max(0, 10 - this.pagina().items.length) }),
  );
  readonly coincidencias = signal<Elemento[]>([]);
  readonly busquedaHecha = signal(false);
  readonly buscando = signal(false);
  readonly guardando = signal(false);
  readonly mostrarAlta = signal(false);
  readonly elementoEnEdicion = signal<Elemento | null>(null);
  readonly errorBusqueda = signal<string | null>(null);
  readonly errorForm = signal<string | null>(null);

  criterios: Record<string, string> = { numeroElemento: '', nombre: '', idAdscripcion: '' };
  forma: Record<string, string> = {
    grado: '',
    primerNombre: '',
    apellidoPaterno: '',
    apellidoMaterno: '',
    numeroElemento: '',
    idAdscripcion: '',
  };

  nombreDe = nombreElemento;

  /** Catálogo administrable `adscripciones` (P15): solo valores activos. */
  readonly adscripciones = signal<ValorCatalogo[]>([]);

  ngOnInit(): void {
    void this.cargarPadron(1);
    void this.cargarAdscripciones();
  }

  /** Opciones del alta/edición: activas + la actual si ya está inactiva. */
  readonly adscripcionesForma = computed(() =>
    opcionesAdscripcion(this.adscripciones(), this.elementoEnEdicion()?.adscripcion),
  );
  readonly adscripcionesBusqueda = computed(() => opcionesAdscripcion(this.adscripciones()));

  private async cargarAdscripciones(): Promise<void> {
    try {
      this.adscripciones.set(await this.catalogos.valores('adscripciones'));
    } catch (err) {
      this.toast.error(mensajeDe(err));
    }
  }

  async buscarCoincidencias(): Promise<void> {
    this.buscando.set(true);
    this.errorBusqueda.set(null);
    try {
      this.coincidencias.set(
        await this.api.get<Elemento[]>('/api/v1/elementos/coincidencias', {
          numeroElemento: this.criterios['numeroElemento'].trim() || undefined,
          nombre: this.criterios['nombre'].trim() || undefined,
          idAdscripcion: this.criterios['idAdscripcion'] || undefined,
        }),
      );
      this.busquedaHecha.set(true);
      this.cancelarForm();
    } catch (err) {
      this.errorBusqueda.set(mensajeDe(err));
    } finally {
      this.buscando.set(false);
    }
  }

  editar(e: Elemento): void {
    this.elementoEnEdicion.set(e);
    this.mostrarAlta.set(false);
    this.errorForm.set(null);
    this.forma = {
      grado: e.grado ?? '',
      primerNombre: e.primerNombre ?? '',
      apellidoPaterno: e.apellidoPaterno ?? '',
      apellidoMaterno: e.apellidoMaterno ?? '',
      numeroElemento: e.numeroElemento ?? '',
      idAdscripcion: e.idAdscripcion ?? '',
    };
  }

  abrirAlta(): void {
    this.elementoEnEdicion.set(null);
    this.errorForm.set(null);
    this.forma = {
      grado: '',
      primerNombre: '',
      apellidoPaterno: '',
      apellidoMaterno: '',
      numeroElemento: '',
      idAdscripcion: '',
    };
    this.mostrarAlta.set(true);
  }

  cancelarForm(): void {
    this.mostrarAlta.set(false);
    this.elementoEnEdicion.set(null);
    this.errorForm.set(null);
    this.forma = {
      grado: '',
      primerNombre: '',
      apellidoPaterno: '',
      apellidoMaterno: '',
      numeroElemento: '',
      idAdscripcion: '',
    };
  }

  async guardar(formulario: NgForm, evento: SubmitEvent): Promise<void> {
    const errorValidacion = validarFormulario(formulario, evento);
    if (errorValidacion) {
      this.errorForm.set(null);
      this.toast.error(errorValidacion);
      return;
    }
    this.guardando.set(true);
    this.errorForm.set(null);
    try {
      const enEdicion = this.elementoEnEdicion();
      // Sin adscripción = null (el backend solo acepta UUID o null).
      const datos = { ...this.forma, idAdscripcion: this.forma['idAdscripcion'] || null };
      if (enEdicion) {
        await this.api.patch(`/api/v1/elementos/${enEdicion.idElemento}`, datos);
        this.toast.ok('Elemento actualizado.');
      } else {
        await this.api.post('/api/v1/elementos', datos);
        this.toast.ok('Elemento registrado en el padrón.');
      }
      this.cancelarForm();
      this.busquedaHecha.set(false);
      this.coincidencias.set([]);
      await this.cargarPadron(1);
    } catch (err) {
      this.toast.error(presentarErrorFormulario(formulario, evento, err));
    } finally {
      this.guardando.set(false);
    }
  }

  async cargarPadron(page: number): Promise<void> {
    try {
      this.pagina.set(
        await this.api.get<Paginado<Elemento>>('/api/v1/elementos', { page, limit: 10 }),
      );
    } catch (err) {
      this.toast.error(mensajeDe(err));
    }
  }
}
