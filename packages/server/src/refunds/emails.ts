import type { PaidWith } from '../payments/mercadoPago';
import { emailLocale, layoutEmail } from '../payments/emailTemplates';

/** What the person is told about a refund (ADR-013), in the language they registered in. */
export type PersonRefundKind = 'done' | 'keyRequest' | 'keyReceived' | 'paid' | 'cancelled';

export interface PersonRefundData {
  firstName: string;
  eventName: string;
  /** Already formatted, e.g. "R$ 70,00". */
  amount: string;
  paidWith: PaidWith;
  /** The page that shows the payment and what became of it. */
  statusUrl: string;
  /** The form where the person gives the Pix key. */
  keyUrl: string;
}

type Locale = 'pt-BR' | 'en' | 'es' | 'zh-CN';

interface Copy {
  subject: (d: PersonRefundData) => string;
  body: (d: PersonRefundData) => string[];
  linkLabel: string;
  link: (d: PersonRefundData) => string;
}

interface LocaleCopy {
  greeting: (name: string) => string;
  signature: (event: string) => string;
  /** Where the money goes back, by how the payment was made. */
  where: Record<PaidWith, string>;
  kinds: Record<PersonRefundKind, Copy>;
}

const COPY: Record<Locale, LocaleCopy> = {
  'pt-BR': {
    greeting: (name) => `Olá, ${name}.`,
    signature: (event) => `Comissão organizadora do ${event}`,
    where: {
      card: 'O valor volta na fatura do cartão usado no pagamento. O prazo depende do banco emissor: pode aparecer na fatura atual ou na seguinte.',
      pix: 'O valor volta para a conta de onde o Pix foi enviado.',
      boleto: 'O valor fica disponível na sua conta do Mercado Pago. Se você não tem conta no Mercado Pago, responda a este e-mail.',
      account: 'O valor volta para a conta do Mercado Pago usada no pagamento.',
      other: 'O valor volta pelo mesmo meio usado no pagamento.',
    },
    kinds: {
      done: {
        subject: (d) => `Pagamento reembolsado (${d.eventName})`,
        body: (d) => [
          `O pagamento de ${d.amount} da sua inscrição no ${d.eventName} foi reembolsado.`,
          COPY['pt-BR'].where[d.paidWith],
          'Com o reembolso, sua inscrição nesta edição foi cancelada.',
        ],
        linkLabel: 'Ver a situação do pagamento',
        link: (d) => d.statusUrl,
      },
      keyRequest: {
        subject: (d) => `Reembolso da inscrição: informe sua chave Pix (${d.eventName})`,
        body: (d) => [
          `A organização do ${d.eventName} vai reembolsar o pagamento de ${d.amount} da sua inscrição por transferência Pix.`,
          'Para receber, informe pelo link abaixo uma chave Pix de uma conta em seu nome.',
          'A chave é usada apenas neste reembolso e é apagada depois do pagamento.',
        ],
        linkLabel: 'Informar a chave Pix',
        link: (d) => d.keyUrl,
      },
      keyReceived: {
        subject: (d) => `Chave Pix recebida (${d.eventName})`,
        body: (d) => [
          'Recebemos sua chave Pix.',
          `A organização fará a transferência de ${d.amount}, e você receberá outro e-mail quando ela for feita.`,
          'Se a chave estiver errada, informe a correta pelo link abaixo.',
        ],
        linkLabel: 'Corrigir a chave Pix',
        link: (d) => d.keyUrl,
      },
      paid: {
        subject: (d) => `Reembolso pago por Pix (${d.eventName})`,
        body: (d) => [
          `A organização do ${d.eventName} transferiu ${d.amount} por Pix para a chave que você informou.`,
          'Com o reembolso, sua inscrição nesta edição foi cancelada. A chave Pix foi apagada do sistema.',
        ],
        linkLabel: 'Ver a situação do pagamento',
        link: (d) => d.statusUrl,
      },
      cancelled: {
        subject: (d) => `Reembolso cancelado (${d.eventName})`,
        body: (d) => [
          `O reembolso de ${d.amount} da sua inscrição no ${d.eventName} foi cancelado pela organização.`,
          'Nenhum valor foi devolvido e sua inscrição continua como estava. Em caso de dúvida, responda a este e-mail.',
        ],
        linkLabel: 'Ver a situação do pagamento',
        link: (d) => d.statusUrl,
      },
    },
  },
  en: {
    greeting: (name) => `Hello, ${name}.`,
    signature: (event) => `${event} organising committee`,
    where: {
      card: 'The amount goes back to the statement of the card used in the payment. The time depends on the card issuer: it can show on the current statement or on the next one.',
      pix: 'The amount goes back to the account the Pix was sent from.',
      boleto: 'The amount is available in your Mercado Pago account. If you do not have a Mercado Pago account, reply to this e-mail.',
      account: 'The amount goes back to the Mercado Pago account used in the payment.',
      other: 'The amount goes back the same way the payment was made.',
    },
    kinds: {
      done: {
        subject: (d) => `Payment refunded (${d.eventName})`,
        body: (d) => [
          `The payment of ${d.amount} for your registration in the ${d.eventName} was refunded.`,
          COPY.en.where[d.paidWith],
          'With the refund, your registration in this edition was cancelled.',
        ],
        linkLabel: 'See the payment status',
        link: (d) => d.statusUrl,
      },
      keyRequest: {
        subject: (d) => `Registration refund: give us your Pix key (${d.eventName})`,
        body: (d) => [
          `The ${d.eventName} organisers will refund the payment of ${d.amount} for your registration by Pix transfer.`,
          'To receive it, use the link below to give a Pix key of an account in your name.',
          'The key is used for this refund only and is erased after the payment.',
        ],
        linkLabel: 'Give the Pix key',
        link: (d) => d.keyUrl,
      },
      keyReceived: {
        subject: (d) => `Pix key received (${d.eventName})`,
        body: (d) => [
          'We received your Pix key.',
          `The organisers will transfer ${d.amount}, and you will get another e-mail once it is done.`,
          'If the key is wrong, give the right one through the link below.',
        ],
        linkLabel: 'Correct the Pix key',
        link: (d) => d.keyUrl,
      },
      paid: {
        subject: (d) => `Refund paid by Pix (${d.eventName})`,
        body: (d) => [
          `The ${d.eventName} organisers transferred ${d.amount} by Pix to the key you gave.`,
          'With the refund, your registration in this edition was cancelled. The Pix key was erased from the system.',
        ],
        linkLabel: 'See the payment status',
        link: (d) => d.statusUrl,
      },
      cancelled: {
        subject: (d) => `Refund cancelled (${d.eventName})`,
        body: (d) => [
          `The refund of ${d.amount} for your registration in the ${d.eventName} was cancelled by the organisers.`,
          'No amount was returned and your registration stays as it was. If you have questions, reply to this e-mail.',
        ],
        linkLabel: 'See the payment status',
        link: (d) => d.statusUrl,
      },
    },
  },
  es: {
    greeting: (name) => `Hola, ${name}.`,
    signature: (event) => `Comisión organizadora del ${event}`,
    where: {
      card: 'El valor vuelve al extracto de la tarjeta usada en el pago. El plazo depende del banco emisor: puede aparecer en el extracto actual o en el siguiente.',
      pix: 'El valor vuelve a la cuenta desde la que se envió el Pix.',
      boleto: 'El valor queda disponible en su cuenta de Mercado Pago. Si no tiene cuenta en Mercado Pago, responda a este correo.',
      account: 'El valor vuelve a la cuenta de Mercado Pago usada en el pago.',
      other: 'El valor vuelve por el mismo medio usado en el pago.',
    },
    kinds: {
      done: {
        subject: (d) => `Pago reembolsado (${d.eventName})`,
        body: (d) => [
          `El pago de ${d.amount} de su inscripción en el ${d.eventName} fue reembolsado.`,
          COPY.es.where[d.paidWith],
          'Con el reembolso, su inscripción en esta edición fue cancelada.',
        ],
        linkLabel: 'Ver la situación del pago',
        link: (d) => d.statusUrl,
      },
      keyRequest: {
        subject: (d) => `Reembolso de la inscripción: informe su clave Pix (${d.eventName})`,
        body: (d) => [
          `La organización del ${d.eventName} va a reembolsar el pago de ${d.amount} de su inscripción por transferencia Pix.`,
          'Para recibirlo, informe por el enlace de abajo una clave Pix de una cuenta a su nombre.',
          'La clave se usa solo en este reembolso y se borra después del pago.',
        ],
        linkLabel: 'Informar la clave Pix',
        link: (d) => d.keyUrl,
      },
      keyReceived: {
        subject: (d) => `Clave Pix recibida (${d.eventName})`,
        body: (d) => [
          'Recibimos su clave Pix.',
          `La organización hará la transferencia de ${d.amount}, y usted recibirá otro correo cuando se haga.`,
          'Si la clave está equivocada, informe la correcta por el enlace de abajo.',
        ],
        linkLabel: 'Corregir la clave Pix',
        link: (d) => d.keyUrl,
      },
      paid: {
        subject: (d) => `Reembolso pagado por Pix (${d.eventName})`,
        body: (d) => [
          `La organización del ${d.eventName} transfirió ${d.amount} por Pix a la clave que usted informó.`,
          'Con el reembolso, su inscripción en esta edición fue cancelada. La clave Pix fue borrada del sistema.',
        ],
        linkLabel: 'Ver la situación del pago',
        link: (d) => d.statusUrl,
      },
      cancelled: {
        subject: (d) => `Reembolso cancelado (${d.eventName})`,
        body: (d) => [
          `El reembolso de ${d.amount} de su inscripción en el ${d.eventName} fue cancelado por la organización.`,
          'No se devolvió ningún valor y su inscripción sigue como estaba. Si tiene dudas, responda a este correo.',
        ],
        linkLabel: 'Ver la situación del pago',
        link: (d) => d.statusUrl,
      },
    },
  },
  'zh-CN': {
    greeting: (name) => `${name}，您好。`,
    signature: (event) => `${event} 组委会`,
    where: {
      card: '款项将退回到付款所用银行卡的账单。到账时间取决于发卡银行，可能出现在本期或下一期账单中。',
      pix: '款项将退回到发出 Pix 的账户。',
      boleto: '款项将存入您的 Mercado Pago 账户。如果您没有 Mercado Pago 账户，请回复此邮件。',
      account: '款项将退回到付款所用的 Mercado Pago 账户。',
      other: '款项将按原付款方式退回。',
    },
    kinds: {
      done: {
        subject: (d) => `付款已退款（${d.eventName}）`,
        body: (d) => [
          `您在 ${d.eventName} 的注册费 ${d.amount} 已退款。`,
          COPY['zh-CN'].where[d.paidWith],
          '退款后，您在本届会议的注册已取消。',
        ],
        linkLabel: '查看付款状态',
        link: (d) => d.statusUrl,
      },
      keyRequest: {
        subject: (d) => `注册费退款：请提供您的 Pix 密钥（${d.eventName}）`,
        body: (d) => [
          `${d.eventName} 组委会将通过 Pix 转账退还您的注册费 ${d.amount}。`,
          '请通过下面的链接提供一个您本人名下账户的 Pix 密钥。',
          '该密钥仅用于本次退款，付款后即删除。',
        ],
        linkLabel: '提供 Pix 密钥',
        link: (d) => d.keyUrl,
      },
      keyReceived: {
        subject: (d) => `已收到 Pix 密钥（${d.eventName}）`,
        body: (d) => [
          '我们已收到您的 Pix 密钥。',
          `组委会将转账 ${d.amount}，转账完成后您会收到另一封邮件。`,
          '如果密钥有误，请通过下面的链接提供正确的密钥。',
        ],
        linkLabel: '更正 Pix 密钥',
        link: (d) => d.keyUrl,
      },
      paid: {
        subject: (d) => `退款已通过 Pix 支付（${d.eventName}）`,
        body: (d) => [
          `${d.eventName} 组委会已通过 Pix 向您提供的密钥转账 ${d.amount}。`,
          '退款后，您在本届会议的注册已取消。Pix 密钥已从系统中删除。',
        ],
        linkLabel: '查看付款状态',
        link: (d) => d.statusUrl,
      },
      cancelled: {
        subject: (d) => `退款已取消（${d.eventName}）`,
        body: (d) => [
          `组委会已取消您在 ${d.eventName} 的注册费 ${d.amount} 的退款。`,
          '没有任何款项被退回，您的注册保持原状。如有疑问，请回复此邮件。',
        ],
        linkLabel: '查看付款状态',
        link: (d) => d.statusUrl,
      },
    },
  },
};

export function renderPersonRefundEmail(
  kind: PersonRefundKind,
  locale: string,
  data: PersonRefundData,
): { subject: string; text: string; html: string } {
  const copy = COPY[emailLocale(locale)];
  const c = copy.kinds[kind];
  return {
    subject: c.subject(data),
    ...layoutEmail({
      greeting: copy.greeting(data.firstName),
      paragraphs: c.body(data),
      linkLabel: c.linkLabel,
      link: c.link(data),
      signature: copy.signature(data.eventName),
    }),
  };
}

// ───────────────────────────── To the organisers (Portuguese, like every notice to them) ─────────────────────────────

/** What the people who can act on a refund are told, at each step. */
export type StaffRefundKind =
  | 'started'
  | 'noAnswer'
  | 'done'
  | 'failed'
  | 'keyRequested'
  | 'keyReceived'
  | 'paid'
  | 'cancelled';

export interface StaffRefundData {
  firstName: string;
  eventName: string;
  /** Whose registration it is. */
  personName: string;
  amount: string;
  paidWith: PaidWith;
  /** Who did the step; empty when it was Mercado Pago or the person. */
  byName: string;
  /** Why Mercado Pago refused, in words, and its code. */
  refusal?: { text: string; code: string };
  /** True when nobody asked the refund in the panel: it was made at Mercado Pago. */
  seenAtMercadoPago?: boolean;
  reason?: string;
  panelUrl: string;
}

/** Mercado Pago's refusal in plain Portuguese. Codes it does not explain are shown as they came. */
export function refusalText(code: string | null): string {
  switch (code) {
    case 'cannot_refund_order':
      return 'o Mercado Pago não permite reembolsar este pedido agora. As causas mais comuns são saldo insuficiente na conta do Mercado Pago e o prazo de 180 dias vencido';
    case 'refund_amount_exceeds':
      return 'o valor pedido é maior que o disponível para reembolso neste pedido';
    case 'order_not_found':
    case 'transaction_not_found':
      return 'o Mercado Pago não encontrou este pedido';
    case 'invalid_credentials':
    case 'unauthorized_payer_token':
    case 'forbidden':
    case 'pa_unauthorized_result_from_policies':
      return 'o Mercado Pago recusou as credenciais do site';
    default:
      return 'o Mercado Pago não detalhou o motivo';
  }
}

const WHERE_STAFF: Record<PaidWith, string> = {
  card: 'O valor volta na fatura do cartão da pessoa, no prazo do banco emissor.',
  pix: 'O valor volta para a conta de onde o Pix foi enviado.',
  boleto: 'O valor fica na conta do Mercado Pago da pessoa. Se ela disser que não tem conta no Mercado Pago, fale com o dono do site.',
  account: 'O valor volta para a conta do Mercado Pago usada no pagamento.',
  other: 'O valor volta pelo mesmo meio usado no pagamento.',
};

const STAFF: Record<StaffRefundKind, { subject: (d: StaffRefundData) => string; body: (d: StaffRefundData) => string[] }> = {
  started: {
    subject: (d) => `Reembolso pedido: ${d.personName}`,
    body: (d) => [
      `${d.byName} pediu ao Mercado Pago o reembolso de ${d.amount} da inscrição de ${d.personName} no ${d.eventName}.`,
      'O Mercado Pago recebeu o pedido e ainda não confirmou. O sistema verifica de novo a cada 10 minutos e avisa quando concluir.',
      'Próximo passo: nenhum por enquanto.',
    ],
  },
  noAnswer: {
    subject: (d) => `Reembolso sem resposta do Mercado Pago: ${d.personName}`,
    body: (d) => [
      `${d.byName} pediu o reembolso de ${d.amount} da inscrição de ${d.personName} no ${d.eventName}, e o Mercado Pago não respondeu.`,
      'Não se sabe ainda se o reembolso foi feito. O sistema verifica de novo a cada 10 minutos.',
      'Próximo passo: abra a aba Reembolsos e use "Verificar no Mercado Pago".',
    ],
  },
  done: {
    subject: (d) => `Reembolso concluído: ${d.personName}`,
    body: (d) => [
      d.seenAtMercadoPago
        ? `O pagamento de ${d.amount} da inscrição de ${d.personName} no ${d.eventName} foi reembolsado diretamente no Mercado Pago, fora do painel do site.`
        : `O Mercado Pago confirmou o reembolso de ${d.amount} da inscrição de ${d.personName} no ${d.eventName}.`,
      WHERE_STAFF[d.paidWith],
      'A inscrição aparece como Reembolsada e a pessoa foi avisada por e-mail.',
      'Próximo passo: nenhum.',
    ],
  },
  failed: {
    subject: (d) => `Reembolso recusado pelo Mercado Pago: ${d.personName}`,
    body: (d) => [
      `O Mercado Pago recusou o reembolso de ${d.amount} da inscrição de ${d.personName} no ${d.eventName}.`,
      `Motivo: ${d.refusal?.text ?? refusalText(null)} (código ${d.refusal?.code ?? 'desconhecido'}).`,
      'Nenhum valor foi devolvido e a inscrição continua paga.',
      'Próximo passo: abra a aba Reembolsos e escolha entre tentar de novo, devolver por Pix ou cancelar o pedido.',
    ],
  },
  keyRequested: {
    subject: (d) => `Reembolso por Pix: chave pedida a ${d.personName}`,
    body: (d) => [
      `${d.byName} iniciou o reembolso de ${d.amount} da inscrição de ${d.personName} no ${d.eventName} por transferência Pix.`,
      `${d.personName} recebeu um e-mail com o link para informar a chave Pix.`,
      'Próximo passo: aguardar a chave. Você receberá outro aviso quando ela chegar.',
    ],
  },
  keyReceived: {
    subject: (d) => `Reembolso por Pix: chave recebida de ${d.personName}`,
    body: (d) => [
      d.byName
        ? `${d.byName} registrou a chave Pix de ${d.personName} para o reembolso de ${d.amount} no ${d.eventName}.`
        : `${d.personName} informou a chave Pix para o reembolso de ${d.amount} no ${d.eventName}.`,
      `Próximo passo: abra a aba Reembolsos, faça o Pix de ${d.amount} para a chave mostrada lá, confira se o nome que o banco exibe é o de ${d.personName} e marque o reembolso como pago.`,
    ],
  },
  paid: {
    subject: (d) => `Reembolso por Pix pago: ${d.personName}`,
    body: (d) => [
      `${d.byName} marcou como pago o reembolso de ${d.amount} da inscrição de ${d.personName} no ${d.eventName}.`,
      'A chave Pix foi apagada do sistema. A inscrição aparece como Reembolsada e a pessoa foi avisada por e-mail.',
      'Próximo passo: nenhum.',
    ],
  },
  cancelled: {
    subject: (d) => `Reembolso cancelado: ${d.personName}`,
    body: (d) => [
      `${d.byName} cancelou o pedido de reembolso de ${d.amount} da inscrição de ${d.personName} no ${d.eventName}.`,
      `Motivo: ${d.reason ?? ''}`,
      'Nenhum valor foi devolvido e a inscrição continua como estava.',
      'Próximo passo: nenhum.',
    ],
  },
};

export function renderStaffRefundEmail(kind: StaffRefundKind, data: StaffRefundData): { subject: string; text: string; html: string } {
  const copy = STAFF[kind];
  return {
    subject: copy.subject(data),
    ...layoutEmail({
      greeting: `Olá, ${data.firstName}.`,
      paragraphs: copy.body(data),
      linkLabel: 'Abrir a aba Reembolsos',
      link: data.panelUrl,
      signature: `Sistema de inscrições do ${data.eventName}`,
    }),
  };
}
