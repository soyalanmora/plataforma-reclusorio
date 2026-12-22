import { MigrationInterface, QueryRunner } from 'typeorm';
import { v7 as uuidv7 } from 'uuid';

/** Igual que `normalizar` del módulo de catálogos (RF-CAT-006): sin espacios extremos, mayúsculas ni acentos. */
function normalizar(nombre: string): string {
  return nombre
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

/**
 * Desempate entre variantes igual de usadas (negativo = gana `a`): la que
 * lleva acentos ("Policía" sobre "Policia"), luego la que empieza con
 * mayúscula ("Guardia Nacional" sobre "guardia nacional") y al final el orden
 * alfabético, que pone "Policía Estatal" antes que "POLICÍA ESTATAL".
 */
function compararEscritura(a: string, b: string): number {
  const acentos = (s: string) => (s.normalize('NFD').match(/[\u0300-\u036f]/g) ?? []).length;
  const mayuscula = (s: string) => (s[0] !== s[0].toLowerCase() ? 1 : 0);
  return acentos(b) - acentos(a) || mayuscula(b) - mayuscula(a) || a.localeCompare(b, 'es');
}

/**
 * P15 (indicación directa 22/12/2026, FUERA del Modelo de Datos v1.0): la
 * adscripción de los elementos deja de ser texto libre y pasa al catálogo
 * administrable `adscripciones`.
 *
 * 1. Crea `adscripciones` con la estructura común de los administrables.
 * 2. Siembra el catálogo con lo ya capturado en `elementos.adscripcion`: un
 *    valor por nombre equivalente (las variantes que solo difieren en
 *    mayúsculas, acentos o espacios se unen; se conserva la escritura más
 *    usada y, en empate, la que dicta `compararEscritura`).
 * 3. Liga cada elemento por `idAdscripcion` y elimina la columna de texto.
 *
 * Corre en una sola transacción: si algo falla no se aplica nada. El down()
 * restaura el texto desde el catálogo (con la escritura unificada).
 */
export class AdscripcionesCatalogo1786900000000 implements MigrationInterface {
  name = 'AdscripcionesCatalogo1786900000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "adscripciones" ("nombre" character varying(255) NOT NULL, "descripcion" character varying(500), "activo" boolean NOT NULL DEFAULT true, "fechaRegistro" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "fechaActualizacion" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "idAdscripcion" uuid NOT NULL, CONSTRAINT "PK_98414c80909b3d67c41cdbe0069" PRIMARY KEY ("idAdscripcion"))`,
    );
    await queryRunner.query(`ALTER TABLE "elementos" ADD "idAdscripcion" uuid`);
    await queryRunner.query(
      `CREATE INDEX "IDX_a1c8d42ce64f289093a724ced5" ON "elementos" ("idAdscripcion") `,
    );

    const capturadas: Array<{ adscripcion: string; total: string }> = await queryRunner.query(
      `SELECT "adscripcion", COUNT(*) AS "total" FROM "elementos"
        WHERE "adscripcion" IS NOT NULL AND TRIM("adscripcion") <> ''
        GROUP BY "adscripcion"`,
    );

    const grupos = new Map<string, { nombre: string; usos: number; variantes: string[] }>();
    for (const fila of capturadas) {
      const nombre = fila.adscripcion.trim();
      const usos = Number(fila.total);
      const clave = normalizar(nombre);
      const grupo = grupos.get(clave);
      if (!grupo) {
        grupos.set(clave, { nombre, usos, variantes: [fila.adscripcion] });
        continue;
      }
      grupo.variantes.push(fila.adscripcion);
      if (usos > grupo.usos || (usos === grupo.usos && compararEscritura(nombre, grupo.nombre) < 0)) {
        grupo.nombre = nombre;
        grupo.usos = usos;
      }
    }

    for (const grupo of grupos.values()) {
      const idAdscripcion = uuidv7();
      await queryRunner.query(
        `INSERT INTO "adscripciones" ("idAdscripcion", "nombre") VALUES ($1, $2)`,
        [idAdscripcion, grupo.nombre],
      );
      await queryRunner.query(
        `UPDATE "elementos" SET "idAdscripcion" = $1 WHERE "adscripcion" = ANY($2)`,
        [idAdscripcion, grupo.variantes],
      );
    }

    await queryRunner.query(`ALTER TABLE "elementos" DROP COLUMN "adscripcion"`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "elementos" ADD "adscripcion" character varying(255)`);
    await queryRunner.query(
      `UPDATE "elementos" e SET "adscripcion" = a."nombre"
         FROM "adscripciones" a WHERE a."idAdscripcion" = e."idAdscripcion"`,
    );
    await queryRunner.query(`DROP INDEX "public"."IDX_a1c8d42ce64f289093a724ced5"`);
    await queryRunner.query(`ALTER TABLE "elementos" DROP COLUMN "idAdscripcion"`);
    await queryRunner.query(`DROP TABLE "adscripciones"`);
  }
}
