// Versão do plugin × versão mínima suportada pela API (`PLUGIN_MIN_VERSION`). Só `x.y.z` numérico: o plugin
// não publica pré-versões. Sem biblioteca: a comparação é de três inteiros.

const VERSION = /^(\d+)\.(\d+)\.(\d+)$/;

function parse(version: string): [number, number, number] | null {
  const match = VERSION.exec(version.trim());
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

export const isPluginVersion = (version: string): boolean => parse(version) !== null;

/** Negativo, zero ou positivo, como `Array.prototype.sort`; nulo se alguma das duas não é `x.y.z`. */
export function comparePluginVersion(a: string, b: string): number | null {
  const left = parse(a);
  const right = parse(b);
  if (!left || !right) return null;
  for (let i = 0; i < 3; i += 1) {
    if (left[i] !== right[i]) return left[i]! - right[i]!;
  }
  return 0;
}

/** Versão em formato inválido conta como abaixo do mínimo: o dev é mandado atualizar o plugin. */
export function isPluginVersionSupported(version: string, minVersion: string): boolean {
  const compared = comparePluginVersion(version, minVersion);
  return compared !== null && compared >= 0;
}
