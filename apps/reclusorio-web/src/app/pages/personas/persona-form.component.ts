import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  inject,
  input,
  OnInit,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import { ToastService } from '../../core/toast.service';
import { Persona } from '../../core/models';
import { calcularEdad } from '../../core/edad';
import { presentarErrorFormulario, validarFormulario } from '../../core/validacion-formulario';
import { conValorActual } from '../../core/ubicaciones';
import {
  ESTADOS_CIVILES_DUMMY,
  GENEROS_DUMMY,
  NACIONALIDADES,
  NIVELES_EDUCATIVOS_DUMMY,
  OCUPACIONES,
  estadosNacimiento,
} from '../../core/persona-opciones';
import { SelectBuscableComponent } from '../../shared/select-buscable.component';
import { SelectorFechaComponent } from '../../shared/selector-fecha.component';
import { DomicilioFormComponent } from '../../shared/domicilio-form.component';
import { IconoComponent } from '../../shared/icono.component';
import { AvisoBorradorComponent } from '../../shared/aviso-borrador.component';
import { autoguardado } from '../../core/sin-conexion/autoguardado';
import { PasoEnvio, PendientesService } from '../../core/sin-conexion/pendientes.service';
import { avisarResultado } from '../../core/sin-conexion/avisos';

/**
 * Alta y modificación de personas (RF-PER-003/005).
 * DP-007: nombre, CURP y fecha de nacimiento obligatorios (valida el backend;
 * aquí solo se marca la obligatoriedad). Nacionalidad, ocupación y estado de
 * nacimiento salen de catálogos oficiales (ver core/persona-opciones.ts);
 * género, estado civil y nivel educativo siguen provisionales hasta que el
 * equipo entregue los valores del ENUM (P3) — el backend acepta texto.
 */
@Component({
  selector: 'rw-persona-form',
  standalone: true,
  imports: [
    FormsModule,
    SelectBuscableComponent,
    SelectorFechaComponent,
    DomicilioFormComponent,
    IconoComponent,
    AvisoBorradorComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './persona-form.component.html',
})
export class PersonaFormComponent implements OnInit, AfterViewInit {
  private readonly toast = inject(ToastService);
  private readonly pendientes = inject(PendientesService);

  readonly modo = input.required<'crear' | 'editar'>();
  readonly inicial = input<Persona | null>(null);
  readonly idFormulario = input('formulario-persona');
  readonly mostrarAcciones = input(true);
  readonly guardada = output<Persona>();
  /** Sin conexión: quedó en la cola de envíos y se mandará sola (P17). */
  readonly encolada = output<void>();

  readonly guardando = signal(false);
  readonly error = signal<string | null>(null);

  /** Sección de domicilio integrada al alta (solo modo crear). */
  private readonly formDomicilio = viewChild<DomicilioFormComponent>('formDomicilio');

  /** Lo capturado se guarda solo en el equipo; si se va el internet no se pierde (P17). */
  readonly borrador = autoguardado({
    formulario: () => (this.alta() ? 'persona-alta' : 'persona-edicion'),
    contexto: () => (this.alta() ? 'nueva' : (this.inicial()?.idPersona ?? '')),
    activo: () => true,
    capturar: () => ({
      modelo: this.modelo,
      domicilio: this.formDomicilio()?.domicilio ?? null,
    }),
    aplicar: (datos: { modelo: Record<string, string>; domicilio?: object | null }) => {
      this.modelo = { ...this.modelo, ...datos.modelo };
      if (datos.domicilio) this.formDomicilio()?.restaurar(datos.domicilio);
    },
    descripcion: () => this.descripcionEnvio(),
    ruta: () =>
      this.alta() ? '/personas/nueva' : `/personas/${this.inicial()?.idPersona}?pestana=datos`,
  });

  // Nacimiento: hoy incluido, sin futuras (QA 03/09 reemplaza al "máximo ayer"
  // del 31/08). El selector lo acota con [soloPasado]; el backend valida igual.

  modelo: Record<string, string> = {
    primerNombre: '',
    apellidoPaterno: '',
    apellidoMaterno: '',
    fechaNacimiento: '',
    alias: '',
    curp: '',
    genero: '',
    estadoCivil: '',
    nivelEducativo: '',
    ocupacion: '',
    nacionalidad: '',
    estadoNacimiento: '',
    numeroTelefono: '',
  };

  /**
   * Opciones de cada select: el catálogo más el valor ya guardado si no está
   * en la lista (registros previos capturados como texto libre).
   */
  generosOpciones(): string[] {
    return conValorActual(GENEROS_DUMMY, this.modelo['genero']);
  }

  estadosCivilesOpciones(): string[] {
    return conValorActual(ESTADOS_CIVILES_DUMMY, this.modelo['estadoCivil']);
  }

  nivelesEducativosOpciones(): string[] {
    return conValorActual(NIVELES_EDUCATIVOS_DUMMY, this.modelo['nivelEducativo']);
  }

  ocupacionesOpciones(): string[] {
    return conValorActual(OCUPACIONES, this.modelo['ocupacion']);
  }

  nacionalidadesOpciones(): string[] {
    return conValorActual(NACIONALIDADES, this.modelo['nacionalidad']);
  }

  estadosNacimientoOpciones(): string[] {
    return conValorActual(estadosNacimiento(), this.modelo['estadoNacimiento']);
  }

  /**
   * El teléfono solo admite dígitos (RF-GEN-004) y máximo 10 (numeración
   * nacional): descarta letras, espacios y símbolos al teclear o pegar.
   * Corrige también el elemento porque ngModel no repinta la vista cuando el
   * valor saneado coincide con el anterior.
   */
  sanearTelefono(input: HTMLInputElement): void {
    const limpio = input.value.replace(/\D+/g, '').slice(0, 10);
    this.modelo['numeroTelefono'] = limpio;
    if (input.value !== limpio) input.value = limpio;
  }

  /** Edad calculada en vivo desde la fecha capturada (RF-GEN-008). */
  edadCalculada(): number | null {
    return calcularEdad(this.modelo['fechaNacimiento']);
  }

  private alta(): boolean {
    return this.modo() === 'crear';
  }

  private descripcionEnvio(): string {
    const nombre = [this.modelo['primerNombre'], this.modelo['apellidoPaterno']]
      .map((v) => v.trim())
      .filter(Boolean)
      .join(' ');
    return `${this.alta() ? 'Alta de persona' : 'Edición de persona'} · ${nombre || 'sin nombre'}`;
  }

  ngOnInit(): void {
    this.cargarInicial();
  }

  ngAfterViewInit(): void {
    // Con el domicilio integrado ya montado: foto base y, si hay, el borrador.
    void this.borrador.iniciar();
  }

  /** «Empezar de cero»: vuelve a los datos guardados (o en blanco en un alta). */
  empezarDeCero(): void {
    void this.borrador.descartar(() => {
      for (const clave of Object.keys(this.modelo)) this.modelo[clave] = '';
      this.cargarInicial();
      this.formDomicilio()?.reiniciar();
    });
  }

  private cargarInicial(): void {
    const p = this.inicial();
    if (!p) return;
    for (const clave of Object.keys(this.modelo)) {
      const valor = (p as unknown as Record<string, unknown>)[clave];
      this.modelo[clave] = valor ? String(valor) : '';
    }
    if (this.modelo['fechaNacimiento']) {
      this.modelo['fechaNacimiento'] = this.modelo['fechaNacimiento'].slice(0, 10);
    }
  }

  async guardar(formulario: NgForm, evento: SubmitEvent): Promise<void> {
    const errorValidacion = validarFormulario(formulario, evento);
    if (errorValidacion) {
      this.error.set(null);
      this.toast.error(errorValidacion);
      return;
    }
    this.guardando.set(true);
    this.error.set(null);
    try {
      const cuerpo = { ...this.modelo, curp: this.modelo['curp'].toUpperCase().trim() };
      const crear = this.modo() === 'crear';
      const idPersona = this.inicial()?.idPersona ?? '';
      const pasos: PasoEnvio[] = crear
        ? [{ metodo: 'POST', url: '/api/v1/personas', cuerpo }]
        : [{ metodo: 'PATCH', url: `/api/v1/personas/${idPersona}`, cuerpo }];
      // Domicilio capturado durante el registro: si falla, la persona YA quedó
      // registrada; se avisa y puede agregarse después desde el expediente.
      const domicilio = this.formDomicilio();
      if (crear && domicilio?.capturado()) {
        pasos.push({
          metodo: 'POST',
          url: '/api/v1/personas/{{0.idPersona}}/domicilios',
          cuerpo: { ...domicilio.domicilio },
          opcional: true,
          etiqueta: 'el domicilio',
        });
      }
      // Sin conexión (o si se cae a la mitad) queda en la cola y se envía sola.
      const resultado = await this.pendientes.enviar({
        formulario: crear ? 'persona-alta' : 'persona-edicion',
        contexto: crear ? 'nueva' : idPersona,
        descripcion: this.descripcionEnvio(),
        ruta: crear ? '/personas/nueva' : `/personas/${idPersona}?pestana=datos`,
        datos: this.borrador.capturar(),
        pasos,
      });
      avisarResultado(
        this.toast,
        resultado,
        crear ? 'el registro de la persona' : 'el cambio de la persona',
        crear
          ? pasos.length > 1
            ? 'Persona y domicilio registrados en el padrón.'
            : 'Persona registrada en el padrón.'
          : 'Datos de la persona actualizados.',
      );
      await this.borrador.terminar();
      if (resultado.enviado) this.guardada.emit(resultado.resultados[0] as unknown as Persona);
      else this.encolada.emit();
    } catch (err) {
      this.toast.error(presentarErrorFormulario(formulario, evento, err));
    } finally {
      this.guardando.set(false);
    }
  }
}
