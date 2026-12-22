import { Column, CreateDateColumn, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

/**
 * P16 (indicación directa 22/12/2026, FUERA del Modelo de Datos v1.0):
 * ajustes del sistema que un administrador cambia desde la interfaz, uno por
 * clave con su valor en JSON. Hoy solo `alerta_audiencia`. Los cambios quedan
 * en la bitácora como cualquier otra tabla del dominio.
 */
@Entity('configuracion')
export class Configuracion {
  @PrimaryColumn({ type: 'varchar', length: 100 })
  clave!: string;

  @Column({ type: 'jsonb' })
  valor!: unknown;

  @UpdateDateColumn({ type: 'timestamptz' })
  fechaActualizacion!: Date;
}

/**
 * P16: recordatorios de audiencia ya enviados, para no repetirlos. Una
 * audiencia se identifica por persona + fecha y hora (la "fecha de la
 * siguiente audiencia" de un registro y la fecha del registro que la documenta
 * después son el mismo evento). La PK hace atómico el "reclamar" un envío.
 */
@Entity('alertas_audiencia')
export class AlertaAudiencia {
  @PrimaryColumn('uuid')
  idPersona!: string;

  @PrimaryColumn({ type: 'timestamptz' })
  fechaAudiencia!: Date;

  /** Anticipación configurada a la que corresponde este aviso. */
  @PrimaryColumn({ type: 'int' })
  anticipacionMinutos!: number;

  /** Registro de audiencias del que salió la fecha. */
  @Column({ type: 'uuid' })
  idAudiencia!: string;

  @CreateDateColumn({ type: 'timestamptz' })
  fechaEnvio!: Date;
}
