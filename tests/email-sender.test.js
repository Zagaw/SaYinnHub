import { test } from "node:test";
import assert from "node:assert/strict";
import nodemailer from "nodemailer";
import { sendVerificationEmail } from "../server/features/email-verification.js";

test("Gmail sender uses TLS, its own address and handles rejected delivery", async (t) => {
  const names = ["EMAIL_PROVIDER", "GMAIL_USER", "GMAIL_APP_PASSWORD"];
  const previous = names.map((name) => process.env[name]);
  let closed = 0,
    reject = false;
  process.env.EMAIL_PROVIDER = "gmail";
  process.env.GMAIL_USER = "sender@gmail.com";
  process.env.GMAIL_APP_PASSWORD = "abcd efgh ijkl mnop";
  t.mock.method(nodemailer, "createTransport", (options) => {
    assert.equal(options.host, "smtp.gmail.com");
    assert.equal(options.secure, true);
    assert.equal(options.port, 465);
    assert.equal(options.auth.pass, "abcdefghijklmnop");
    return {
      async sendMail(message) {
        assert.equal(message.from.address, "sender@gmail.com");
        assert.equal(message.to, "friend@example.com");
        assert.match(message.text, /123456/);
        if (reject)
          throw new Error("SMTP authentication failure with private details");
        return { accepted: [message.to] };
      },
      close() {
        closed++;
      },
    };
  });
  try {
    await sendVerificationEmail("friend@example.com", "123456");
    reject = true;
    await assert.rejects(
      sendVerificationEmail("friend@example.com", "123456"),
      (e) => e.status === 503 && !e.message.includes("private"),
    );
    assert.equal(closed, 2);
    delete process.env.GMAIL_APP_PASSWORD;
    await assert.rejects(
      sendVerificationEmail("friend@example.com", "123456"),
      /not configured/,
    );
  } finally {
    names.forEach((name, i) => {
      if (previous[i] === undefined) delete process.env[name];
      else process.env[name] = previous[i];
    });
  }
});
