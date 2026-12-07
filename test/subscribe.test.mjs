// The addresses that add a feed to a calendar app in one tap (public/lib/subscribe.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { subscribeLinks } from '../public/lib/subscribe.js';

const TOKEN = 'Example_Token-0123456789abcdefghijklmnopqrs';
const FEED = `https://hushaut.example.com/cal/${TOKEN}.ics`;

test('each way in is built from the feed address, in the form its app expects', () => {
  const links = subscribeLinks(FEED, 'hushaut');
  assert.equal(links.https, FEED);
  assert.equal(links.webcal, `webcal://hushaut.example.com/cal/${TOKEN}.ics`);
  assert.equal(links.apple, links.webcal);
  assert.equal(links.google, `https://calendar.google.com/calendar/render?cid=${encodeURIComponent(links.webcal)}`);
  assert.equal(links.outlookLive, `https://outlook.live.com/calendar/0/addfromweb?url=${encodeURIComponent(FEED)}&name=hushaut`);
  assert.equal(links.outlookWork, `https://outlook.office.com/calendar/0/addfromweb?url=${encodeURIComponent(FEED)}&name=hushaut`);
});

test('the feed address and the name are encoded, so a name cannot add a parameter and a colon cannot end the address', () => {
  const links = subscribeLinks(FEED, 'Example home & more=1');
  assert.ok(links.outlookLive.endsWith('&name=Example%20home%20%26%20more%3D1'));
  assert.equal(new URL(links.outlookLive).searchParams.get('url'), FEED);
  assert.equal(new URL(links.outlookWork).searchParams.get('name'), 'Example home & more=1');
  assert.equal(new URL(links.google).searchParams.get('cid'), links.webcal);
  assert.ok(!links.google.includes('webcal://'), 'the webcal address is inside the query, encoded');
});

test('a plain http feed (a local run) becomes webcal too, and only the scheme changes', () => {
  assert.equal(subscribeLinks(`http://127.0.0.1:8080/cal/${TOKEN}.ics`, 'x').webcal, `webcal://127.0.0.1:8080/cal/${TOKEN}.ics`);
});
