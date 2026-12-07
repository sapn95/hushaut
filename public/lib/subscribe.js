// The addresses that add a member's feed to a calendar app in one tap. One
// function builds all of them, so that the page and its test agree on every
// character. The feed address holds the member's secret, and so does each
// result: they are written into the page for that member only, never into a
// log or into an address of the app itself.

/**
 * `feedUrl` is the https address of the feed, `name` what the calendar app
 * calls it. Returns the address of each way in:
 * `google` and `apple` take the `webcal:` form of the feed, `outlookLive` and
 * `outlookWork` the https one with a name, `https` and `webcal` are the plain
 * feed addresses for "copy" and for an app that asks for a URL.
 */
export function subscribeLinks(feedUrl, name) {
  const webcal = feedUrl.replace(/^https?:/, 'webcal:');
  const enc = encodeURIComponent;
  const outlook = host => `https://${host}/calendar/0/addfromweb?url=${enc(feedUrl)}&name=${enc(name)}`;
  return {
    https: feedUrl,
    webcal,
    google: `https://calendar.google.com/calendar/render?cid=${enc(webcal)}`,
    apple: webcal,
    outlookLive: outlook('outlook.live.com'),
    outlookWork: outlook('outlook.office.com'),
  };
}
