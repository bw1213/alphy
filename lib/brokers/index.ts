/** 계좌 id → 증권사. 새 증권사는 BrokerAdapter 를 만들어 kisBroker(나머지 전부를 맡음) 앞에 넣는다 */
import { kisBroker } from "./kis";
import { tossBroker } from "./toss";
import type { BrokerAdapter } from "./types";

export const BROKERS: BrokerAdapter[] = [tossBroker, kisBroker];

export const brokerOf = (acct?: string): BrokerAdapter => BROKERS.find((b) => b.owns(acct)) ?? kisBroker;

export type { BrokerAdapter } from "./types";
