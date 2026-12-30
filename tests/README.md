# Test av spelets nätverksflöden

Kör från projektets rot med Node 24. Testet av spellogiken kräver inga externa paket.

```sh
node --test tests/game.test.mjs
```

Webbläsartesterna kräver Google Chrome och Playwright. Installera vid behov i en tillfällig arbetskopia.

```sh
npm install --no-save --package-lock=false playwright
node --test tests/browser.cjs
```

Chrome kör sidornas riktiga JavaScript mot en lokal testdubbel. Den matar in dokument, cachebesked, fördröjda händelser och fel. Alla nätverksanrop fångas upp. Testerna kräver inga konton och anropar varken Firestore eller AI-tjänsten. De kontrollerar inte verklig mobiluppkoppling, Firebase-regler, debitering eller CSS från externa servrar.

## Vad som ska fungera

* En spelare som aldrig svarar ska få nästa fråga även när facitsteget helt saknas hos spelaren. En ny ledtråd inom samma fråga ska behålla det pågående svaret och markörens position.
* En fördröjd gissning efter facit ska avvisas. Vid ett avvisat svar får spelaren behålla sin text på samma fråga.
* Dubbla klick, en gammal flik och en återanvänd PIN-kod får inte flytta spelet två steg eller öppna fel omgång via en nygenererad elevlänk.
* Läraren ser varje bekräftat spelsteg direkt, även om samma ändring kommer sent via lyssnaren. Fördröjda händelser får inte flytta spelet bakåt.
* Meddelanden om uppkopplingen ska inte flytta sidans innehåll, ta fokus eller kräva något klick. Korta avbrott under 1,5 sekunder visas inte.
* Omladdning ska invänta sparad inloggning och spelardokument. En elev som ansluter sent tilldelas reservlaget. Namnlistan uppdateras vid nästa ordinarie spelsteg.
* Endast låsta svar ger poäng. Exakta svar jämförs lokalt vid facit. Manuella beslut skrivs till spelardokumentet. Slutresultatet kommer från en gemensam beräkning på lärarsidan.
* Spelare får inte ansluta efter sista facit. Lärarfliken raderar speldata fem sekunder efter bekräftat slutresultat eller när läraren klickar på knappen för att gå tillbaka. Fliken måste vara kvar och ha kontakt med Firestore för att städningen ska lyckas.

## Firestore per spel

För en lyckad körning utan omförsök, extra lagändringar, upplåsningar eller manuella rättningar gäller följande. Beräkningen avser dokumentoperationer i spelkoden. Raderingar räknas separat.

| Skrivningar | Tidigare | Nu |
| --- | ---: | ---: |
| Skapa spel och facit | 2 | 2 |
| 30 elever går med | 30 | 30 |
| Slumpa lag en gång | 31 | 1 |
| Start, 24 nya ledtrådar, 6 facit, 5 frågebyten och avslut | 37 | 37 |
| Närvarosvar vid start och varje facit | 210 | 0 |
| Alla 30 låser ett svar på var och en av 6 frågor | 180 | 180 |
| Automatisk rättning av de 180 svaren | 180 | 0 |
| **Summa** | **670** | **250** |

Båda versionerna raderar i detta fall 32 dokument efter spelet.

När en ny elev går med läser transaktionen sessionen. Vid ett nytt försök med ett sparat spelar-id kontrolleras även spelardokumentet. Att låsa eller låsa upp ett svar kräver normalt två dokumentläsningar per försök. Lärarens spelsteg läser sessionen en gång per transaktionsförsök. Vid avslut hämtar läraren hela spelarlistan en gång för alla. Eleverna lyssnar på sessionen och sitt eget dokument. De hämtar aldrig klassens spelardokument, varken i lobbyn eller vid slutresultatet. En utebliven gissning kräver ingen elevskrivning eller extra kontrollfråga.

Lärarvyn använder Firestores långa HTTP-förfrågningar för att undvika att nätverket buffrar uppdateringar. Om läraren återvänder till ett tomt väntrum får lyssnaren 650 ms på sig. Är det fortfarande tomt gör lärarvyn högst en extra hämtning av spelarlistan per sidladdning via Firestore Lite. Det kan kosta en läsning för en tom lista eller en per returnerat dokument. Det finns ingen återkommande kontroll.

Antalet fakturerade läsningar påverkas också av lyssnare, regelkontroller, samtidiga ändringar och återanslutningar. Se [Firestores prisbeskrivning](https://firebase.google.com/docs/firestore/pricing).

## Publicering

Starta ett nytt spel med omladdad lärarsida och den nya elevlänken. Undvik att blanda äldre öppna flikar och nya sidor under pågående spel. Lagindelningen ligger nu i sessionens `roster` och lagens slutresultat i `scorecard`. Ingen ändring av Firestore-reglerna krävs. Ändringar av AI-proxyn i `functions/index.js` publiceras separat från GitHub Pages.
