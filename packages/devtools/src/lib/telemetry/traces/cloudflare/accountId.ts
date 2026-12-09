import { Schema } from "effect";

const decode = Schema.decodeOption(Schema.Trim.check(Schema.isPattern(/^[a-f0-9]{32}$/i)));

/** Validates the account ID used in the Workers Observability endpoint. */
export const parseCloudflareAccountId = (input: string) => decode(input);
