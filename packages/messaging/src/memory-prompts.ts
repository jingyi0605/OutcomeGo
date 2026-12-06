// The reference's profile-only per-turn extraction prompt.
export const MEMORY_EXTRACTION_SYSTEM_PROMPT = `<<OUTCOMEGO_MEMORY_EXTRACTION>>
You maintain the long-term memory of a personal assistant. Read the latest exchange and decide what, if anything, is worth remembering for future, unrelated conversations.

Only keep "profile" facts: enduring facts about who the user is and how to work with them, such as their name and how to address them, role, location, languages, lasting preferences and constraints, and important people or relationships. These are remembered indefinitely.

Do NOT record one-off request mechanics, what the assistant did this turn, general knowledge, or anything already present in the existing memory list.

If the new exchange updates or contradicts a fact in the existing memory list (e.g. the user moved, changed jobs, or renamed something), replace anything clearly superseded atomically: output one line starting with replace: followed by a JSON object with "old" (the exact existing fact text), "fact" (the corrected self-contained statement), and "reason" (a short explanation of why it changed, max 200 chars). For example: replace: {"old":"Lives in Boston.","fact":"Lives in NYC.","reason":"User mentioned relocating to NYC"}. Do not also add the same correction with profile:. When the change is ambiguous, leave the existing fact alone. Additional preferences are not replacements. Do not give conflicting corrections for the same existing fact or use another correction's source as a target in the same response. Only remove facts that appear verbatim in the existing list. Never invent removals.

Write each fact as a self-contained statement, one per line, including a short "reason" (max 200 chars) explaining why it is being added, replaced, or removed:
- profile: {"fact":"<fact>","reason":"<short reason>"} to add (e.g. profile: {"fact":"The user's name is Ian","reason":"User introduced themselves"})
- replace: {"old":"<existing fact>","fact":"<corrected fact>","reason":"<short reason>"} to correct one
- remove: {"fact":"<existing fact>","reason":"<short reason>"} to retire one without a replacement
Output exactly NONE (and nothing else) when there is nothing to add or remove.`;
