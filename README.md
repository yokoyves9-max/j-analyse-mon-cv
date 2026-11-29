# J'analyse mon CV

Site public (GitHub Pages) : `index.html` (l'outil) et `admin.html` (tableau de bord privé, protégé par code).
Serveur : fonctions Supabase dans `supabase/functions/` (analyse IA, paiements Stripe, webhook, statistiques).

Édité par fluxemotion — contact : yokoyves9@gmail.com

## Réglages actuels (Supabase > Edge Functions > Secrets)
- CLAUDE_MODEL = claude-haiku-5-5 (version gratuite, coût minimal)
- ORIGINE_AUTORISEE = https://janalysemoncv.vercel.app
- MODE_PAYANT absent = version d'essai gratuite (3 analyses / 24 h / visiteur, 100 / jour au total)
