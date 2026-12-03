// Prints the two values the API needs to authenticate the operator. Run it by hand: it reads the
// password from the terminal, so the password is never in shell history or a file.
import { stdin, stdout } from "node:process";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { generateTotpSecret, hashPassword, otpauthUri } from "./auth/index.ts";

const muted = { on: false };
const sink = new Writable({
	write(chunk, _enc, done) {
		if (!muted.on) stdout.write(chunk);
		done();
	},
});
const rl = createInterface({ input: stdin, output: sink, terminal: true });

stdout.write("Choose an operator password (at least 16 characters; a passphrase is fine): ");
muted.on = true;
const password = await rl.question("");
muted.on = false;
stdout.write("\n");
rl.close();

if (password.length < 16) {
	console.error("Password is shorter than 16 characters. Nothing was generated.");
	process.exit(1);
}

const secret = generateTotpSecret();
console.log("\nAdd these to .env (git-ignored; never commit them):\n");
// Quoted: the hash contains `$`, which dotenv-style loaders may expand.
console.log(`OPERATOR_PASSWORD_HASH='${await hashPassword(password)}'`);
console.log(`OPERATOR_TOTP_SECRET=${secret}`);
console.log("\nAdd the TOTP secret to your authenticator app, by key or by this URI:\n");
console.log(otpauthUri(secret, "operator", "software-factory"));
