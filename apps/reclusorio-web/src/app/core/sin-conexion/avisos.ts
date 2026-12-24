import { ToastService } from '../toast.service';
import { ResultadoEnvio } from './pendientes.service';

/**
 * Mensajes al guardar un formulario con PendientesService (P17).
 * `registro`: «la audiencia», «el traslado»... `archivos`: cuántos se eligieron
 * (sin conexión no se guardan; se adjuntan cuando el registro ya existe).
 */
export function avisarResultado(
  toast: ToastService,
  resultado: ResultadoEnvio,
  registro: string,
  textoOk: string,
  archivos = 0,
): void {
  if (resultado.enviado) {
    for (const aviso of resultado.avisos) toast.error(`Se guardó ${registro}, pero ${aviso}`);
    toast.ok(textoOk);
    return;
  }
  toast.info(
    `Sin conexión: se guardó ${registro} en este equipo y se enviará automáticamente cuando vuelva el internet.`,
  );
  if (archivos > 0) {
    toast.error(
      'Los archivos elegidos no se guardan sin conexión: adjúntalos desde el registro cuando ya se haya enviado.',
    );
  }
}

/** Id del registro principal que devolvió el primer paso del envío. */
export function idCreado(resultado: ResultadoEnvio, campo: string): string | null {
  if (!resultado.enviado) return null;
  const valor = resultado.resultados[0]?.[campo];
  return typeof valor === 'string' ? valor : null;
}
