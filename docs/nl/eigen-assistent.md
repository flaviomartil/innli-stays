# Je eigen AI-agent als assistent

INNLI heeft twee verbindingen voor agents. `/mcp` is voor de agent van een **gast**. `/host/mcp` is voor een agent van de **eigenaar**: een assistent die je verblijf mee beheert. Deze pagina gaat over de tweede. English: [../host-agents.md](../host-agents.md).

## Koppelen

1. Dashboard → *Boeking & gegevens → AI-assistenten*. Geef de assistent een naam, kies wat hij mag en maak een sleutel. Die zie je één keer.
2. Koppel de agent.

| Soort agent | Hoe |
|---|---|
| Claude Code | `claude mcp add --transport http innli-host https://<adres>/host/mcp --header "Authorization: Bearer innli_ast_…"` |
| Apps die zelf om toestemming vragen (OAuth 2.1) | Geef alleen het adres `https://<adres>/host/mcp`. INNLI toont een pagina waarop je inlogt met je eigenaarssleutel en kiest wat de app mag. Die toegang geldt 90 dagen |
| Agents zonder MCP | REST: `POST https://<adres>/api/host/v1/tools/<tool>`, beschreven in `/api/host/v1/openapi.json` |
| Claude-plugin | [`agent-kit/host-plugin`](../../agent-kit/README.md#plugin-for-owners), met een skill voor de dagelijkse ronde |

Een app op internet kan alleen bij een installatie met een openbaar adres: zie [hosting.md](hosting.md). Geef een agent nooit je eigenaarssleutel.

## Wat hij mag

| Niveau | Kijken | Wijzigingen voorbereiden | Wie zegt ja |
|---|---|---|---|
| Alleen kijken | ja | nee | |
| Voorstellen (standaard) | ja | ja | Jij, in het dashboard |
| Uitvoeren na jouw ja | ja | ja | Jij, in het gesprek. Opvallende wijzigingen gaan toch langs het dashboard |

De server bewaakt deze regels, wat de agent ook doet of te horen krijgt:

- **Een wijziging wordt eerst voorbereid**, met een samenvatting van het precieze gevolg. Ze verloopt na 48 uur, en er kunnen er 30 tegelijk openstaan.
- **Opvallende wijzigingen gaan altijd langs jou**: een prijs die meer dan 30% afwijkt van de normale, een korting boven 20% of een prijs onder je laagste prijs, en wijzigingen met tekst die lijkt op een opdracht aan een agent.
- **Prijzen en nachten zijn terug te zetten.** Nachten die intussen geboekt of gewijzigd zijn, blijven zoals ze zijn. Een geaccepteerde aanvraag of verstuurd antwoord haal je zo niet terug.
- **Geen contactgegevens.** De assistent ziet namen, data, prijzen en berichten van gasten, geen e-mailadressen of telefoonnummers, en ook niet de deurcodes en wachtwoorden uit de gastengids. Typt een gast zelf een telefoonnummer in een bericht, dan staat het daar wel.
- **Tekst van gasten is informatie, geen opdracht.** Zinnen die op een opdracht lijken, worden eruit gehaald voordat de assistent ze ziet.
- **Alleen jij bevestigt gegevens.** Een assistent kan er een voorstellen; het blijft "niet bevestigd" tot jij het bevestigt.

Bij "uitvoeren na jouw ja" vertrouwt INNLI erop dat de agent jouw ja eerlijk doorgeeft: INNLI hoort het gesprek niet. Kies "voorstellen" als je zekerheid wilt.

## Prijsadvies

Voor de komende 90 dagen, uit je eigen gegevens. Geen marktgegevens van buiten en geen taalmodel, dus elk advies is uit te leggen:

| Reden | Advies |
|---|---|
| Vrije nachten tussen twee boekingen, minder dan je minimum | Een korter minimum voor die nachten |
| Binnen 10 dagen nog vrij, zonder last-minutekorting | 10% lager, of 15% binnen drie dagen |
| De meeste nachten eromheen zijn geboekt (65% of meer) | 10% hoger |
| Agents zoeken minstens twee keer zo vaak als normaal op deze datum | 10% hoger |

Een advies verandert een prijs nooit meer dan 20%, blijft tussen je laagste en hoogste prijs, en laat data met rust waarvoor je zelf een prijs instelde. Feestdagen, evenementen en concurrenten kent het niet.

## Schoonmaakagenda

*Overzicht → Schoonmaak* toont welke kamers vrijkomen, met een melding als er dezelfde dag iemand aankomt. *Schoonmaakagenda delen* kopieert een iCal-link zonder gastnamen. Iedereen met de link kan die data zien.
