import nodemailer, { type TransportOptions } from 'nodemailer';

export interface MessageOptions {
  from: string;
  to: string;
  subject: string;
  text: string;
  smtpConfig: TransportOptions;
}

export async function sendEmail(messageOptions: MessageOptions): Promise<void> {
  const { from, to, subject, text, smtpConfig } = messageOptions;

  const transporter = nodemailer.createTransport(smtpConfig);
  const nodemailerMessage = {
    from,
    to,
    subject,
    text,
  };

  await transporter.sendMail(nodemailerMessage);
}
