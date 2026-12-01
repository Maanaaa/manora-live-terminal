// Mode dégradé : si l'API ne répond plus pendant un moment, la passerelle allume elle-même la lumière
// de la borne (en local, par MQTT), pour que les photos restent éclairées sans les règles du serveur.
// Module pur : il dit seulement quand basculer, index.ts publie la commande.

export type FallbackAction = 'activate' | 'restore' | null;

export class FallbackLight {
  private readonly afterMs: number;
  private readonly now: () => number;
  private lastOk: number;
  private active = false;

  constructor(afterMs: number, now: () => number = Date.now) {
    this.afterMs = afterMs;
    this.now = now;
    // Au démarrage, on laisse le délai courir : un Pi qui démarre sans réseau bascule aussi.
    this.lastOk = now();
  }

  get isActive() {
    return this.active;
  }

  /** L'API a répondu. Renvoie 'restore' si on sort du mode dégradé. */
  ok(): FallbackAction {
    this.lastOk = this.now();
    if (!this.active) return null;
    this.active = false;
    return 'restore';
  }

  /** L'API n'a pas répondu. Renvoie 'activate' une seule fois, quand le délai est dépassé. */
  failed(): FallbackAction {
    if (this.active || this.now() - this.lastOk < this.afterMs) return null;
    this.active = true;
    return 'activate';
  }
}
