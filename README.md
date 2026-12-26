# Eton

Voor de gebruiker heet deze app **Voeding**. Eton is de technische naam: de repository, de Worker, de opslag
en de Opdracht *Eton Gewicht* houden die, want daar hangen de dagboeken en bestaande koppelingen aan.

Een eenvoudig eetdagboek waar je tegen kunt praten. Je vertelt, typt of fotografeert
wat je hebt gegeten; Eton schat de calorieën en macro's, laat zien wat je vandaag nog
kunt eten en houdt je gewicht en weekvoortgang bij.

## Wat erin zit

- **Vandaag**: wat je nog over hebt, de week in ringen, tegels voor macro's en water, maaltijden en
  ideeën voor wat er nog past.
- **De plus** in het midden van de tabbalk, op elke pagina: vaste keuzes bij de maaltijd van nu, inspreken, typen of een foto van je bord, eventueel met een toelichting
  zoals "de helft opgegeten". Je controleert de schatting voordat die in je dagboek komt.
- **Trends**: je gemiddelden naast de periode ervoor (7 dagen, 30 dagen of dit jaar), twaalf weken
  calorieën, je weekdagen en maaltijden. Een tik op een tegel zoomt in, bijvoorbeeld op eiwit: per dag
  of maand tegenover je doel, per maaltijd en per product. De app haalt hiervoor de dagen vanaf
  1 januari vorig jaar op, pas als je de pagina opent.
- **Voortgang**: hoe ver je bent naar je doelgewicht en in welk tempo, hoe vaak je je doelen haalde, je
  gewicht met een rustige trendlijn, een weekreview (wat je gewicht volgens je calorieën had moeten doen
  en wat het echt deed), calorieën van de laatste 7 dagen en je macroverdeling.
- **Profiel** (`#doelen`): gewicht, doelgewicht en tempo, een berekend of eigen caloriedoel, een
  eigen macroverdeling, je account en je gegevens.

## Vormgeving

De app volgt de stijl van het gezondheidsdashboard (`index.html` in Health-Dashboard): dezelfde
lettertypes, kleuren, conclusiekaart, tegels en zwevende tabs. Roze (`--food`) is de hoofdkleur, net als
op de pagina Voeding daar; de achtergrond en de plus zijn geel. De tabbalk heeft dezelfde opbouw als in de
trainingsapp (`trainen.html`). Verandert de stijl van het dashboard, pas dan de variabelen bovenin
`public/index.html` mee aan.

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

Een installeerbare web-app met een klein eigen servertje op Cloudflare Workers. Iedereen
logt in met een eigen account en heeft een eigen dagboek.

| Onderdeel | Bestand | Wat het doet |
|-----------|---------|--------------|
| App | `public/` | de pagina, het app-icoon, `manifest.webmanifest` en `sw.js` (opent ook zonder internet) |
| Server | `src/worker.js` | accounts, de vraag aan Claude, uitschrijven van opnames, gegevens uit Apple Health en de opslag |
| Accounts | Durable Object `Accounts` | gebruikers, sessies, de uitnodigingscode en de Claude-sleutel |
| Dagboek | Durable Object `Store` | per gebruiker één eigen dagboek |
| Spraak | Workers AI (Whisper) | zet wat je inspreekt om in tekst; draait bij Cloudflare, zonder extra sleutel |
| Instellingen | `wrangler.jsonc` | naam, opslag en de variabelen hieronder |

Eén keer inloggen: logt de beheerder in, dan zet de Worker ook de cookie `__Secure-apps` voor het hele domein (`COOKIE_DOMAIN`, zie `src/shared-login.js`). Het dashboard en de andere apps lezen die. Andersom vraagt de pagina bij het openen via `POST /api/session` of er elders al is ingelogd.

#### Accounts

- Het **eerste account** dat wordt aangemaakt is de beheerder. Doe dat dus meteen na het
  online zetten.
- De beheerder vult in de app de **Claude API-sleutel** in (Profiel → Beheer en
  uitnodigen). Die geldt voor iedereen; de kosten zijn voor de beheerder.
- Anderen maken alleen een account via de **uitnodigingslink** van de beheerder. Een
  nieuwe link maken maakt de oude ongeldig.
- De beheerder kan een lid een tijdelijk wachtwoord geven of verwijderen. Er worden geen
  e-mails verstuurd; het e-mailadres is alleen de inlognaam.
- Is de beheerder het wachtwoord kwijt, dan werkt een eenmalige **herstelcode** via *Wachtwoord vergeten?* op
  het inlogscherm. Zet in `wrangler.jsonc` bij `RECOVERY_HASH` de einddatum en de SHA-256 van een lange
  willekeurige code (nooit de code zelf), of zet de code als geheim `RECOVERY_CODE` bij Cloudflare.
- E-mailadres (`POST /api/email`) en wachtwoord (`POST /api/password`) wijzig je met je huidige wachtwoord. Het
  gezondheidsdashboard gebruikt dezelfde accounts en biedt allebei aan op zijn eigen pagina.
- Wachtwoorden worden alleen als PBKDF2-hash bewaard. Niemand ziet het dagboek van een ander.

#### Apple Health

Een web-app kan niet zelf in Apple Health kijken. Daarom stuurt de iPhone-app **Health Auto Export**
de gegevens rechtstreeks naar Eton. Dat is dezelfde aanpak als in Health-Dashboard, maar zonder
Google Drive ertussen, omdat Eton een eigen server heeft.

- Onder **Profiel → Apple Health** maak je een geheime **sleutel**. Die zie je één keer; de server
  bewaart alleen een hash. Een nieuwe sleutel maakt de oude ongeldig.
- In Health Auto Export is één automatisering van het type REST API genoeg: *Health Metrics*,
  samengevat per dag, met alleen gewicht en actieve energie. Rustenergie, stappen, slaap en een tweede
  automatisering met *Workouts* mogen erbij, maar hoeven niet. Adres: `/api/health`, met de header `Authorization: Bearer
  <sleutel>`. Formaat JSON, Export Version 2, periode Default, Batch Requests uit. Zonder geldige
  sleutel antwoordt de server met 401.
- `src/health-parser.js` rekent het bestand om (kJ naar kcal, pond naar kilo, mijl naar km). Per dag
  telt de bron met de hoogste som, zodat iPhone en Watch niet worden opgeteld. Een nacht hoort bij de
  dag waarop je wakker wordt. Alleen gewicht, stappen, actief verbruik, rustverbruik, beweegminuten,
  slaap en trainingen worden bewaard; de rest wordt genegeerd.
- Samenvoegen: per veld wint de nieuwe waarde, een nacht wordt als geheel vervangen, en trainingen
  worden vervangen binnen de periode van het bestand. Twee keer hetzelfde sturen verandert niets.
- Het totale verbruik (actief + rust) staat onder **Voortgang** en telt niet mee in het caloriedoel,
  want dat rekent al met je activiteitsniveau. Calorieën van trainingen zitten al in het actieve deel.

De gratis **Opdracht** (Shortcuts) bestaat ook nog, maar stuurt alleen je gewicht:

- De Opdracht heeft een **koppellink**: `/api/health/<sleutel>`, met de sleutel in het adres zelf.
- De Opdracht stuurt met `POST` naar die link een JSON-veld `gewicht` met één regel per weging,
  zoals `2026-12-12;82,3`. Ook andere datumnotaties worden begrepen. Per dag telt de eerste weging.
- De server bewaart de wegingen apart (`health`); de app neemt bij het openen alleen nieuwe of
  gewijzigde wegingen over in je gewichtslijst. Een weging die je in de app wist, komt niet terug.
- **Opdracht op iPhone zetten** maakt een nieuwe koppellink, zet die op het klembord en opent de ondertekende
  Opdracht `public/Eton Gewicht.shortcut`. Bij het toevoegen vraagt iOS om de link (importvraag).
- De Opdracht stuurt zijn invoer mee (`invoer`). Alleen bij `nu` (de knop **Nu ophalen** in Eton)
  stuurt de server een `melding` terug, en alleen dan toont de Opdracht een melding. Automatiseringen
  (ochtend, na een training, bij het openen van apps) mogen hem dus vaak starten: dat blijft stil.
  De Opdracht gebruikt bewust alleen voorwaarden "heeft (g)een waarde"; een vergelijking met tekst
  ("bevat") kwam op de iPhone leeg aan.
- De Opdracht wordt gemaakt met `opdracht/maak-opdracht.py` en moet op een Mac worden ondertekend
  met `shortcuts sign` (zie het script). Na een wijziging: opnieuw maken, ondertekenen en committen.

#### Koppeling met het gezondheidsdashboard

Het dashboard (Health-Dashboard, Worker `trainen`) praat zonder sleutel met deze Worker, via de
ingang `Apps` in `src/worker.js`. Alleen een Worker in hetzelfde Cloudflare-account met een binding
op die ingang (`"service": "eton", "entrypoint": "Apps"`) komt daar; via internet is hij niet te
bereiken. Hij werkt altijd met de gegevens van de beheerder. Hernoem of verwijder `Apps` niet: dan
kan het dashboard niet meer online worden gezet. Een nieuwe app sluit op dezelfde manier aan.

- `GET /totals?since=JJJJ-MM-DD`: per dag het aantal producten (`n`), `kcal`, `c`, `p`, `f` en
  `water`, plus de wegingen en het huidige doel (met `kg`, het doelgewicht, als dat is ingevuld). Namen van maaltijden zitten er niet in.
  `src/totals.js` rekent het doel uit met dezelfde regels als `goals()` in de pagina: pas ze samen
  aan, de test vergelijkt ze.
- `POST /health`: een levering van Health Auto Export die het dashboard doorgeeft. Zo stuurt de iPhone
  van de beheerder alleen naar het dashboard. Rechtstreeks sturen met een eigen sleutel kan nog steeds,
  en genodigden doen het altijd zo. Komt dezelfde levering twee keer binnen, dan verandert er niets.

De oude manier, `GET /api/totals` met een leessleutel, werkt nog voor sleutels die al gemaakt zijn.
De app maakt er geen nieuwe meer.

#### Back-up

**Profiel → Je gegevens → Back-up bewaren** maakt één JSON-bestand met alle dagen, het profiel en de
gegevens uit Apple Health. Terugzetten vanuit de app kan nog niet.

#### Online zetten

Koppel deze repository in het Cloudflare-dashboard aan een Worker (Settings → Builds) en
kies de branch die gepubliceerd moet worden. Elke push naar die branch gaat vanzelf live.
Met de terminal kan het ook:

```bash
npm install
```

```bash
npx wrangler deploy
```

Open daarna het adres van de Worker, maak het eerste account en vul de Claude-sleutel in.
Wie de sleutel liever bij Cloudflare bewaart, zet daar het geheim `ANTHROPIC_API_KEY`;
dat gaat voor op de sleutel uit de app.

#### Instellingen in `wrangler.jsonc`

| Variabele | Standaard | Betekenis |
|-----------|-----------|-----------|
| `CLAUDE_MODEL` | `claude-sonnet-5-5` | welk Claude-model de schatting maakt; de beheerder kan in de app Sonnet, Opus of Haiku kiezen |
| `USER_DAILY_LIMIT` | `100` | hoogste aantal berekeningen per persoon per dag |
| `DAILY_AI_LIMIT` | `300` | hoogste aantal berekeningen per dag voor iedereen samen |

#### Lokaal proberen

```bash
npm run dev
```

```bash
npm test        # het omrekenen van Health Auto Export en de dagtotalen
```

## Rekenregels

Het caloriedoel volgt de formule van Mifflin-St Jeor maal je activiteitsniveau, met
1.100 kcal per dag voor elke kilo per week. Voedingswaarden zijn schattingen en geen
medisch advies.

De **weekreview** loopt van maandag tot en met zondag:

- *Verwacht* = (gemiddeld gelogd − geschat verbruik) × 7 / 7.700. Dagen zonder invoer krijgen het
  gemiddelde van de andere dagen; onder de 4 gelogde dagen rekent Eton niets uit.
- *Echt* = de verandering van de trendlijn, niet van losse wegingen. De trendlijn is een lokale
  gewogen regressie en kan in de laatste dagen nog iets verschuiven als er wegingen bijkomen.
- Een verschil onder 0,25 kg geldt als ruis. Pas als het twee weken op rij dezelfde kant op wijst
  (met minstens 3 wegingen per week) noemt Eton mogelijke oorzaken.
- Een tip van Claude komt er alleen als je erom vraagt en telt mee voor de daglimiet.
