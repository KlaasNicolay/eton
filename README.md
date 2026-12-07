# Eton

Een eenvoudig eetdagboek waar je tegen kunt praten. Je vertelt of typt wat je hebt
gegeten; Eton schat de calorieën en macro's, laat zien wat je vandaag nog kunt eten
en houdt je gewicht en weekvoortgang bij.

## Wat erin zit

- **Dagboek**: calorie-ring (gegeten, over, doel), macrobalken, maaltijden, water en
  ideeën voor wat er nog past.
- **Voortgang**: calorieën van de laatste 7 dagen, macroverdeling tegenover je doel en
  je gewichtsverloop.
- **Doelen**: gewicht, doelgewicht en tempo, een berekend of eigen caloriedoel en een
  eigen macroverdeling.

## Hoe het werkt

De hele app is één bestand, `index.html`, zonder build-stap. Het is gemaakt om als
Claude-artifact te draaien en gebruikt daar vier voorzieningen:

| Voorziening | Waarvoor |
|-------------|----------|
| `dictation` | inspreken (Chrome en de Claude desktop-app) |
| `sample`    | Claude schat voedingswaarden en bedenkt ideeën |
| `db` + `user` | je dagboek staat privé in je Claude-account, op elk apparaat hetzelfde |

Buiten Claude opent het bestand ook gewoon in een browser. Dan bewaart het je dagboek
in die browser en voer je eten handmatig in; het automatisch berekenen werkt alleen in
Claude.

Het caloriedoel volgt de formule van Mifflin-St Jeor maal je activiteitsniveau, met
1.100 kcal per dag voor elke kilo per week. Voedingswaarden zijn schattingen en geen
medisch advies.
