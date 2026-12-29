# Bijdragen aan INNLI

English: [CONTRIBUTING.md](CONTRIBUTING.md).

Fijn dat je wilt helpen. English is welcome too.

## Snel beginnen

```bash
npm install
npm run demo        # demo met voorbeeldverblijven op http://localhost:3000
npm test            # alle tests
npm run typecheck
```

Node.js 22.18 of nieuwer. Er is geen build-stap: Node draait de TypeScript direct.

## Waar hulp welkom is

- **Koppelingen met boekingssystemen.** De live-API staat beschreven in [docs/connector-contract.md](docs/nl/connector-contract.md); Beds24 is een voorbeeld.
- **Vertalingen:** gastpagina's en e-mails in meer talen (`src/i18n`).
- **Agents:** probeer INNLI met jouw agent en meld wat beter kan. Zie [agent-kit](agent-kit/README.md).
- **Fouten:** open een issue met je versie (`/health`) en wat je deed.

## Zoek iets dat bij je past

Er staan ongeveer 100 issues open, gesorteerd op niveau. Bij elk staat waarom het helpt, waar je moet kijken en wanneer het klaar is. De issues zijn in het Engels; je mag in het Nederlands reageren.

| Niveau | Wat het vraagt |
|---|---|
| 🌱 [Starter](https://github.com/laaielichter/innli-stays/issues?q=is%3Aissue+is%3Aopen+label%3A%22level%3A+starter%22) | Geen kennis van de code. Een vertaling, een pagina uitleg, één nieuw feit |
| 🌿 [Makkelijk](https://github.com/laaielichter/innli-stays/issues?q=is%3Aissue+is%3Aopen+label%3A%22level%3A+easy%22) | Een kleine wijziging in een paar bestanden |
| 🌳 [Gemiddeld](https://github.com/laaielichter/innli-stays/issues?q=is%3Aissue+is%3Aopen+label%3A%22level%3A+medium%22) | Wat denkwerk, met tests |
| 🏔️ [Moeilijk](https://github.com/laaielichter/innli-stays/issues?q=is%3Aissue+is%3Aopen+label%3A%22level%3A+hard%22) | Een echt project. Deel eerst je plan in het issue |

Laat een reactie achter bij het issue dat je wilt doen, dan doet niemand hetzelfde werk dubbel. Kom je er niet uit? Vraag het daar. Elke vraag is welkom, en een half afgemaakte pull request is een prima manier om hulp te vragen.

## Open source, ook in de toekomst

De kern van INNLI is AGPL-3.0 en blijft open: alles staat hier, voor iedereen. Grote partijen die INNLI gesloten willen inbouwen, kunnen een commerciële licentie nemen ([COMMERCIAL.md](COMMERCIAL.nl.md)). Daarmee blijft het project betaalbaar en onafhankelijk.

## Afspraken

- Houd onbekende gegevens onbekend: INNLI verzint nooit iets voor een agent.
- Schrijf een test bij elke wijziging (`test/`), en zorg dat `npm test` en `npm run typecheck` slagen.
- Door een pull request te sturen, ga je akkoord met de [bijdragersovereenkomst](CLA.nl.md). Daarmee kan je bijdrage zowel onder de AGPL als onder de commerciële licentie gebruikt worden.
