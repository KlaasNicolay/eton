# Eton

Een eenvoudig eetdagboek waar je tegen kunt praten. Je vertelt, typt of fotografeert
wat je hebt gegeten; Eton schat de calorieën en macro's, laat zien wat je vandaag nog
kunt eten en houdt je gewicht en weekvoortgang bij.

## Wat erin zit

- **Dagboek**: calorie-ring (gegeten, over, doel), macrobalken, maaltijden, water en
  ideeën voor wat er nog past.
- **Invoer**: inspreken, typen of een foto van je bord, eventueel met een toelichting
  zoals "de helft opgegeten". Je controleert de schatting voordat die in je dagboek komt.
- **Voortgang**: calorieën van de laatste 7 dagen, macroverdeling tegenover je doel en
  je gewichtsverloop.
- **Doelen**: gewicht, doelgewicht en tempo, een berekend of eigen caloriedoel en een
  eigen macroverdeling.

## Twee manieren om het te gebruiken

De app zelf is één bestand, `public/index.html`, zonder build-stap. Hetzelfde bestand
draait op twee plekken.

### 1. Als pagina in Claude

Daar gebruikt het de voorzieningen van Claude:

| Voorziening | Waarvoor |
|-------------|----------|
| `dictation` | inspreken (Chrome en de Claude desktop-app) |
| `sample`    | Claude schat voedingswaarden uit tekst en foto's en bedenkt ideeën |
| `db` + `user` | je dagboek staat privé in je Claude-account, op elk apparaat hetzelfde |

### 2. Als eigen app op je telefoon

Een installeerbare web-app met een klein eigen servertje op Cloudflare Workers:

| Onderdeel | Bestand | Wat het doet |
|-----------|---------|--------------|
| App | `public/` | de pagina, het app-icoon, `manifest.webmanifest` en `sw.js` (opent ook zonder internet) |
| Server | `src/worker.js` | vraagt Claude om de schatting, schrijft ingesproken opnames uit en bewaart je dagboek |
| Spraak | Workers AI (Whisper) | zet wat je inspreekt om in tekst; draait bij Cloudflare, zonder extra sleutel |
| Opslag | Durable Object `Store` | één privé dagboek, gedeeld door al je apparaten |
| Instellingen | `wrangler.jsonc` | naam, opslag en de twee variabelen hieronder |

Alles onder `/api/` vraagt om je toegangscode. Zonder code kan niemand je dagboek lezen
of op jouw kosten laten rekenen.

#### Online zetten

Je hebt een (gratis) Cloudflare-account en een Claude API-sleutel nodig.

```bash
npm install
```

```bash
npx wrangler deploy
```

```bash
npx wrangler secret put ANTHROPIC_API_KEY
```

```bash
npx wrangler secret put APP_CODE
```

`APP_CODE` is de toegangscode die je zelf verzint; kies iets langs. Open daarna het
adres dat `wrangler deploy` toont, vul bij de eerste berekening je code in en kies in
je browser "Zet op beginscherm".

Het kan ook zonder terminal: koppel deze repository in het Cloudflare-dashboard aan een
Worker (Settings → Builds) en zet de twee geheimen bij Settings → Variables and Secrets.
Elke push naar de gekoppelde branch wordt dan vanzelf gepubliceerd.

#### Instellingen in `wrangler.jsonc`

| Variabele | Standaard | Betekenis |
|-----------|-----------|-----------|
| `CLAUDE_MODEL` | `claude-opus-5-5` | welk Claude-model de schatting maakt |
| `DAILY_AI_LIMIT` | `300` | hoogste aantal berekeningen per dag, als rem op de kosten |

#### Lokaal proberen

Zet `ANTHROPIC_API_KEY` en `APP_CODE` in een bestand `.dev.vars` (staat in
`.gitignore`) en start:

```bash
npm run dev
```

## Rekenregels

Het caloriedoel volgt de formule van Mifflin-St Jeor maal je activiteitsniveau, met
1.100 kcal per dag voor elke kilo per week. Voedingswaarden zijn schattingen en geen
medisch advies.
