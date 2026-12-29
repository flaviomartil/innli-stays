# The owner's own AI agent

INNLI has two connections for agents. `/mcp` is for the agent of a **guest**. `/host/mcp` is for an agent of the **owner**: an assistant that helps run the stay. This page is about the second one. Nederlands: [nl/eigen-assistent.md](nl/eigen-assistent.md).

## Connecting

1. Dashboard → *Booking & details → AI assistants*. Give the assistant a name, choose what it may do, and make a key. The key is shown once.
2. Connect the agent.

| Kind of agent | How |
|---|---|
| Claude Code | `claude mcp add --transport http innli-host https://<address>/host/mcp --header "Authorization: Bearer innli_ast_…"` |
| Apps that ask for access themselves (OAuth 2.1) | Give only the address `https://<address>/host/mcp`. INNLI shows a page where the owner signs in with the owner key and chooses what the app may do. That key works for 90 days |
| Agents without MCP | REST: `POST https://<address>/api/host/v1/tools/<tool>`, described in `/api/host/v1/openapi.json` |
| Claude plugin | [`agent-kit/host-plugin`](../agent-kit/README.md#plugin-for-owners), with a skill for the daily round |

An app on the internet can only reach an installation that has a public address: see [hosting.md](hosting.md). Never give an agent the owner key itself.

## What it may do

| Level | Reads | Prepares changes | Who says yes |
|---|---|---|---|
| Only look | yes | no | |
| Propose (default) | yes | yes | The owner, in the dashboard |
| Carry out after a yes | yes | yes | The owner, in the conversation. Unusual changes still go to the dashboard |

The server keeps these rules, whatever the agent does or is told:

- **A change is prepared first**, with a summary of its exact effect. It expires after 48 hours, and there can be 30 open at a time.
- **Unusual changes always go to the owner**: a price more than 30% from the normal price, a discount above 20% or a price below the room's lowest price, and changes that involve text that looks like an instruction to an agent.
- **Prices and nights can be put back.** Nights that were booked or changed in the meantime are left alone. An accepted request or a sent answer cannot be taken back this way.
- **No contact details.** The assistant sees guests' names, dates, prices and messages. It is not given e-mail addresses or phone numbers, or the door codes and passwords in the guest guide. A guest who types a phone number in a message does share it that way.
- **Text from guests is data.** It is cleaned of instruction-like sentences before the assistant sees it.
- **Only the owner confirms facts.** An assistant can suggest one; it stays "not confirmed" until the owner confirms it.

With "carry out after a yes", INNLI relies on the agent to report the owner's yes truthfully: it cannot hear the conversation. Choose "propose" when you want certainty.

## Tools

| | |
|---|---|
| **Look** | `host_briefing` (what needs attention today), `list_bookings`, `list_questions`, `list_wishes`, `list_reviews`, `get_room_calendar`, `get_performance`, `get_price_advice`, `get_passport`, `get_guest_guide`, `list_turnovers`, `list_changes` |
| **Prepare a change** | `decide_request`, `answer_question`, `set_nights`, `set_prices`, `offer_on_wish`, `reply_to_review`, `set_guide_section`, `suggest_fact` |
| **Finish** | `confirm_change`, `withdraw_change`, `undo_change` |

The connection also offers a prompt, `morning_round`. Answers carry `nextActions` with the arguments filled in.

When availability and prices come from a live booking system, change them there: `set_nights`, `set_prices` and price advice do not apply.

## Price advice

For the next 90 days, from the stay's own data. No outside market data and no language model, so every suggestion can be explained:

| Reason | Suggestion |
|---|---|
| Free nights between two bookings, fewer than the minimum stay | A shorter minimum stay for those nights |
| Still free within 10 days, and no last-minute discount applies | 10% lower, or 15% within three days |
| Most nights around it are booked (65% or more) | 10% higher |
| Agents search for this date at least twice as often as usual | 10% higher |

A suggestion never moves a price by more than 20%, stays between the room's lowest and highest price, and leaves dates alone for which the owner set a price. It does not know holidays, events or competitors.

## Cleaning calendar

*Overview → Cleaning* lists the rooms that become empty, with same-day arrivals marked. *Share cleaning calendar* copies an iCal link without guest names. Anyone with the link can read those dates.
