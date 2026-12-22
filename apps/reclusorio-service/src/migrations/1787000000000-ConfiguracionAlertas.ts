import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * P16 (indicación directa 22/12/2026, FUERA del Modelo de Datos v1.0):
 * - `configuracion`: ajustes del sistema por clave (hoy `alerta_audiencia`:
 *   activa + anticipaciones en minutos). Sin fila, el servicio usa el valor
 *   por defecto (activa, 1 día antes).
 * - `alertas_audiencia`: recordatorios de audiencia ya enviados (persona +
 *   fecha de la audiencia + anticipación), para no repetirlos.
 */
export class ConfiguracionAlertas1787000000000 implements MigrationInterface {
  name = 'ConfiguracionAlertas1787000000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "configuracion" ("clave" character varying(100) NOT NULL, "valor" jsonb NOT NULL, "fechaActualizacion" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_2399565f7d32d0ae082e88dc893" PRIMARY KEY ("clave"))`,
    );
    await queryRunner.query(
      `CREATE TABLE "alertas_audiencia" ("idPersona" uuid NOT NULL, "fechaAudiencia" TIMESTAMP WITH TIME ZONE NOT NULL, "anticipacionMinutos" integer NOT NULL, "idAudiencia" uuid NOT NULL, "fechaEnvio" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_f998e0470b55568d19e1ab06f3a" PRIMARY KEY ("idPersona", "fechaAudiencia", "anticipacionMinutos"))`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "alertas_audiencia"`);
    await queryRunner.query(`DROP TABLE "configuracion"`);
  }
}
