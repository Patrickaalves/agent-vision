const MIN = 50;
const MAX = 300;
const STEP = 10;

/** O tamanho do texto de um arquivo, em porcentagem, `steps` passos acima ou abaixo. */
export const zoomBy = (percent = 100, steps = 0) => Math.min(MAX, Math.max(MIN, Math.round(percent / STEP + steps) * STEP));
