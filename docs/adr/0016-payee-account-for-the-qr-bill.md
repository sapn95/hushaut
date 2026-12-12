# 16. A payee account and the QR bill that pays it

## Context

0.18.0 lets a person who is owed money say where to send it, and lets the person who owes pay with the banking app by scanning a Swiss QR bill that the settle page draws. Until now hushaut only read bills in the browser and recorded settlements after the fact. An IBAN with a name and an address is personal data, and the app so far kept no data of that kind except the sign-in address and the pictures.

## Decision

**Where it lives.** In the database, in a table of its own, `member_account` (migration 15): one row per member with the household id, the IBAN, the holder name, the street, the house number, the postal code, the town, the country and the time. SQL checks the lengths and a trigger refuses a row whose member belongs to another household. The member row gets `account_version`, a counter that only goes up. It survives a removal, so a page that was open before a removal cannot overwrite a later account by accident.

**Who writes it.** Only the owner, for themselves. The route takes the member from the sign-in and ignores any member id in the body. There is no route to write or remove the account of another person, and administrators have none either. A write quotes `account_version` like other writes (400 without it, 409 when it moved), and carries the same origin and `X-Requested-With` checks as every write.

**Who reads it.** Two places and no others. The owner sees their own account on `/more/account`. A person who owes the owner money may open the bill page for exactly that debt. Every other page, the JSON of the API, the CSV and JSON exports, the calendar feed, the MCP server, the profile and the member lists never hold it. Log lines never hold it, and the history says only that an account was set, changed or removed, with no value. The More page says whether an account is set and nothing more. The nightly dump is the SQLite file, so it does hold the account in the clear. The README says so.

**What is accepted.** An IBAN of Switzerland or Liechtenstein with a valid check number (mod 97). A QR-IBAN, recognised by the institution identifier 30000 to 31999 in positions five to nine, is refused, because a bill with a QR-IBAN needs a QR reference and this bill has none. The holder, the street, the house number, the postal code and the town follow the Swiss field limits (70, 70, 16, 16 and 35 characters) and the Latin character set of the standard. The address is always the structured type S. Spaces in the IBAN are removed.

**When a bill is offered.** One store call, `accounts.open`, decides it for both the link and the page, and every refusal is the same `NotFoundError` (404): the creditor and the debtor are active members of the household, they are different, the debtor owes the creditor now according to the ledger, and the creditor has an account. A closed month does not matter, because what is owed now already includes what was carried over. A person who owes nothing, a member who left, a member without an account, an id that is not a member and the person themselves all get the same answer as an id that does not exist, so the page cannot be used to learn who has an account. Removing the account takes the bill away at once, because nothing is cached (`no-store`).

**The amount.** Everything that is owed by default, or a part that is typed. A part is at least one Rappen and at most what is owed at that moment. More is refused on the page with a text and no code.

**The payload.** Swiss Payment Standard 0200, coding 1, currency CHF, the creditor as type S, no ultimate creditor, an empty debtor block, reference type NON with no reference, the message `hushaut <month>` of the household's current month, and the trailer EPD. `buildQrBill` in `public/lib/qrbill.js` builds it, and the existing parser (`parseQrBill`) accepts what it builds, which a test checks.

**The code.** A QR encoder without a dependency, `public/lib/qrcode.js`: byte mode with UTF-8, error correction level M, the smallest version up to 25, all eight masks scored with the four penalty rules, format and version information, and a vector picture as inline SVG with a quiet zone of four modules, black on white. The Swiss cross sits in the middle at no more than 7/46 of the side, as the standard asks. The picture carries an alternative text that names the amount and the payee's short name and never the IBAN. The CSP does not change: the picture is markup, not an image file, and needs no `data:` or `blob:`.

**The cross and the error correction.** The cross covers modules that the code needs. A test counts, for every version, how many code words of each block the cross destroys, and checks that this is below what level M can repair (half the error correction words). The worst measured block loses 6 of 12 (version 14).

**What the page says.** The payee and the details as text for typing, the sum, a hint that the code is read from another screen (the banking app on a phone cannot scan its own screen), the remark that it is not a payment slip, and a link to record the payment with the amount filled in. hushaut does not know that the money moved, so the settlement is still recorded by a person.

**Rate limit.** A light one: 20 requests per minute and person to the bill page, kept in memory, and 429 above that. It stops a loop and a stuck tab. It does not stop a determined member, who is signed in anyway.

**Not offered.** No PDF, no payment slip, no reference number, no scan from the app's side, no QR code in an e-mail or a notification.

## Consequences

The dump holds IBANs of the household's members in the clear, so whoever reads the backup reads them. A person who does not want that does not set an account. The encoder is a module of its own to maintain. The cross costs some error correction, which the test keeps in bounds. A debtor can read the creditor's IBAN, name and address on the bill page: that is what a payment needs. A creditor can see it only for their own account.
