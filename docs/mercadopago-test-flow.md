# Contratação FllaMoney — configuração de teste

Para este roteiro, copie `MERCADOPAGO_ACCESS_TOKEN` do seletor **Teste** da aplicação no Mercado Pago. O formato `APP_USR` também pode ser usado em produção, então o prefixo sozinho não identifica o ambiente; confira o seletor antes de copiar. Esta entrega deve ser validada apenas com credenciais de teste.

## Variáveis locais

Configure as variáveis somente em `fllatech-money-api/.env` (arquivo ignorado pelo Git):

```dotenv
MERCADOPAGO_ACCESS_TOKEN=APP_USR-...
MERCADOPAGO_WEBHOOK_SECRET=...
MERCADOPAGO_TEST_PAYER_EMAIL=email-da-conta-compradora-de-teste
API_PUBLIC_URL=http://localhost:3000
FRONTEND_URL=http://localhost:5173
FRONTEND_ORIGIN=http://localhost:5173
```

O token e o segredo de webhook ficam apenas na API. Não coloque esses valores em `fllatech-money/.env`, no browser ou em mensagens de chat. Fora do ambiente local, as URLs públicas devem usar HTTPS.

## Webhook de teste

Cadastre no painel da aplicação de teste Mercado Pago o endpoint:

```text
{API_PUBLIC_URL}/billing/webhooks/mercadopago
```

Habilite os eventos de Assinaturas e Pagamentos. O endpoint verifica `x-signature` com HMAC-SHA256 e consulta os recursos no Mercado Pago; eventos recebidos do navegador nunca ativam uma organização. Para webhook do painel alcançar a máquina local, `API_PUBLIC_URL` precisa apontar para um endpoint HTTPS público que encaminhe à API local.

## Roteiro

1. Crie contas vendedora e compradora de teste do mesmo país. Configure o Access Token da vendedora de teste e defina `MERCADOPAGO_TEST_PAYER_EMAIL` com o e-mail da compradora de teste. O e-mail informado no cadastro FllaMoney permanece como identidade da conta FllaMoney.
2. Inicie a API e o frontend depois de configurar as variáveis. A API registra a migration `023-billing-signups` no fluxo de migrations já existente.
3. Abra `/contract`, escolha plano e ciclo, informe a conta e endereço e continue ao checkout hospedado. O backend associa a assinatura ao comprador de teste.
4. No checkout de teste, entre com a conta compradora de teste e informe um cartão de teste do Mercado Pago.
5. Depois do retorno, a página consulta a assinatura e as cobranças pelo backend. Aguarde a confirmação da cobrança inicial. O tenant e seu administrador só são ativados quando o pagamento autoritativo está `approved` e o valor/ciclo correspondem ao plano salvo no servidor.
6. Entre com o e-mail e a senha cadastrados. O fluxo atual continuará exigindo configuração de MFA antes do acesso financeiro.

## Limites desta entrega

- Pix permanece indisponível, sem criação de cobrança.
- Não foram incluídos gerenciamento posterior de alteração/cancelamento de plano, inadimplência, estorno ou recuperação de cobrança.
- As credenciais e contas de teste não estão no repositório, então o checkout real de ponta a ponta precisa ser validado no ambiente com credenciais TEST.
- A tabela e as migrations não foram executadas manualmente em banco de produção nesta entrega.
