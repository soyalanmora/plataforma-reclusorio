import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  HostListener,
  computed,
  effect,
  forwardRef,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { ControlValueAccessor, NG_VALUE_ACCESSOR } from '@angular/forms';
import { normalizarUbicacion } from '../core/ubicaciones-dummy';
import { abrirHaciaArriba } from './desplegable';
import { IconoComponent } from './icono.component';

/** Opción con valor persistible (p. ej. UUID) y etiqueta visible. */
export interface OpcionSelect {
  valor: string;
  etiqueta: string;
}

/** Convierte valores de catálogo ({id, nombre}) en opciones del select. */
export function aOpciones(valores: Array<{ id: string; nombre: string }>): OpcionSelect[] {
  return valores.map((v) => ({ valor: v.id, etiqueta: v.nombre }));
}

/**
 * Ordinales en español → su valor. Sin ellos "CUARTO DE EJECUCION" quedaría
 * antes de "PRIMERO DE EJECUCION" por ser alfabético (catálogo juez_juzgados).
 * Las claves van normalizadas: minúsculas y sin acentos.
 */
const ORDINALES = new Map<string, number>([
  ['primer', 1],
  ['primero', 1],
  ['primera', 1],
  ['segundo', 2],
  ['segunda', 2],
  ['tercer', 3],
  ['tercero', 3],
  ['tercera', 3],
  ['cuarto', 4],
  ['cuarta', 4],
  ['quinto', 5],
  ['quinta', 5],
  ['sexto', 6],
  ['sexta', 6],
  ['septimo', 7],
  ['septima', 7],
  ['octavo', 8],
  ['octava', 8],
  ['noveno', 9],
  ['novena', 9],
  ['decimo', 10],
  ['decima', 10],
  ['undecimo', 11],
  ['undecima', 11],
  ['decimoprimero', 11],
  ['decimoprimera', 11],
  ['duodecimo', 12],
  ['duodecima', 12],
  ['decimosegundo', 12],
  ['decimosegunda', 12],
]);

/**
 * Clave de orden de una etiqueta: [grupo, número, texto]. El grupo mantiene
 * juntos los tres tipos de valor que conviven en un mismo catálogo, en vez de
 * intercalarlos:
 *   0 → puramente numéricas ("1", "2" … "21"), de menor a mayor
 *   1 → las que abren con un ordinal ("PRIMERO DE EJECUCION" … "CUARTO …")
 *   2 → el resto ("N/A", nombres propios), alfabéticas
 */
function claveDeOrden(etiqueta: string): [number, number, string] {
  const texto = normalizarUbicacion(etiqueta);
  if (/^\d+$/.test(texto)) return [0, Number(texto), texto];
  const ordinal = ORDINALES.get(texto.split(' ')[0] ?? '');
  if (ordinal !== undefined) return [1, ordinal, texto];
  return [2, 0, texto];
}

/**
 * Orden de las opciones de un select: alfabético A-Z, salvo los números (que
 * van de menor a mayor, no carácter por carácter: "MÓDULO 2" antes que
 * "MODULO 10") y los ordinales en español. Ignora mayúsculas y acentos, igual
 * que la fn `normalizar` de catálogos.
 */
export function compararEtiquetas(a: string, b: string): number {
  const [grupoA, numA, textoA] = claveDeOrden(a);
  const [grupoB, numB, textoB] = claveDeOrden(b);
  if (grupoA !== grupoB) return grupoA - grupoB;
  if (numA !== numB) return numA - numB;
  return textoA.localeCompare(textoB, 'es', { sensitivity: 'base', numeric: true });
}

/**
 * Select con buscador integrado (RF-GEN: captura asistida por catálogo).
 * Compatible con ngModel/formularios (ControlValueAccessor): se usa igual que
 * un <select>, pero al abrirlo ofrece un campo para filtrar las opciones
 * ignorando acentos y mayúsculas.
 */
@Component({
  selector: 'rw-select-buscable',
  standalone: true,
  imports: [IconoComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './select-buscable.component.html',
  providers: [
    {
      provide: NG_VALUE_ACCESSOR,
      useExisting: forwardRef(() => SelectBuscableComponent),
      multi: true,
    },
  ],
})
export class SelectBuscableComponent implements ControlValueAccessor {
  private readonly host = inject(ElementRef<HTMLElement>);

  /** Cadenas simples (valor = etiqueta) u objetos {valor, etiqueta} (p. ej. UUID + nombre). */
  readonly opciones = input<Array<string | OpcionSelect>>([]);
  readonly placeholder = input('— Seleccione —');
  /** id del botón, para asociarlo con el label del formulario. */
  readonly idCampo = input('');
  /**
   * true → además del catálogo se puede usar el texto buscado tal cual
   * (captura manual cuando el valor no existe en la lista).
   */
  readonly permitirLibre = input(false);

  readonly valor = signal('');
  readonly abierto = signal(false);
  readonly filtro = signal('');
  readonly deshabilitado = signal(false);
  /** true → el panel se abre hacia arriba (sin espacio abajo). */
  readonly haciaArriba = signal(false);

  private readonly normalizadas = computed<OpcionSelect[]>(() =>
    this.opciones()
      .map((o) => (typeof o === 'string' ? { valor: o, etiqueta: o } : o))
      .sort((a, b) => compararEtiquetas(a.etiqueta, b.etiqueta)),
  );

  readonly filtradas = computed(() => {
    const f = normalizarUbicacion(this.filtro());
    const opciones = this.normalizadas();
    return f ? opciones.filter((o) => normalizarUbicacion(o.etiqueta).includes(f)) : opciones;
  });

  /** Texto visible del valor elegido (para UUIDs muestra su nombre). */
  readonly etiquetaSeleccionada = computed(() => {
    const v = this.valor();
    if (!v) return '';
    return this.normalizadas().find((o) => o.valor === v)?.etiqueta ?? v;
  });

  /** Texto libre ofrecible: hay filtro, se permite y no coincide exacto con una opción. */
  readonly textoLibre = computed(() => {
    if (!this.permitirLibre()) return '';
    const texto = this.filtro().trim();
    if (!texto) return '';
    const buscado = normalizarUbicacion(texto);
    const existe = this.normalizadas().some((o) => normalizarUbicacion(o.etiqueta) === buscado);
    return existe ? '' : texto;
  });

  private readonly campoBusqueda = viewChild<ElementRef<HTMLInputElement>>('campoBusqueda');

  private alCambiar: (valor: string) => void = () => undefined;
  private alTocar: () => void = () => undefined;

  constructor() {
    // Enfoca el buscador en cuanto el desplegable termina de pintarse
    // (el effect corre tras el render, seguro en zoneless).
    effect(() => {
      if (this.abierto()) this.campoBusqueda()?.nativeElement.focus();
    });
  }

  writeValue(valor: string | null): void {
    this.valor.set(valor ?? '');
  }

  registerOnChange(fn: (valor: string) => void): void {
    this.alCambiar = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.alTocar = fn;
  }

  setDisabledState(deshabilitado: boolean): void {
    this.deshabilitado.set(deshabilitado);
    if (deshabilitado) this.cerrar();
  }

  alternar(boton?: HTMLElement): void {
    if (this.deshabilitado()) return;
    if (this.abierto()) {
      this.cerrar();
      return;
    }
    // ~300px: buscador + lista (max-h-56). Sin espacio abajo, se abre arriba.
    this.haciaArriba.set(boton ? abrirHaciaArriba(boton, 300) : false);
    this.abierto.set(true);
    this.filtro.set('');
  }

  cerrar(): void {
    if (!this.abierto()) return;
    this.abierto.set(false);
    this.filtro.set('');
    this.alTocar();
  }

  elegir(valor: string): void {
    this.valor.set(valor);
    this.alCambiar(valor);
    this.cerrar();
  }

  /** Enter en el buscador elige la primera coincidencia visible (o el texto libre). */
  elegirPrimera(evento: Event): void {
    evento.preventDefault();
    const primera = this.filtradas()[0];
    if (primera !== undefined) this.elegir(primera.valor);
    else if (this.textoLibre()) this.elegir(this.textoLibre());
  }

  /** Esc con el desplegable abierto solo lo cierra, sin llegar al modal contenedor. */
  cerrarConEscape(evento: Event): void {
    if (!this.abierto()) return;
    evento.preventDefault();
    evento.stopPropagation();
    this.cerrar();
  }

  @HostListener('document:click', ['$event'])
  clicFuera(evento: MouseEvent): void {
    if (this.abierto() && !this.host.nativeElement.contains(evento.target as Node)) {
      this.cerrar();
    }
  }
}
