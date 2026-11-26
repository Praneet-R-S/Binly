const axios = require('axios');

// Sends an SMS via Twilio when TWILIO_* env vars are set.
// Without a provider: in development the message is printed to the server console;
// in production sending fails, so OTP login is unavailable until a provider is configured.
async function sendSms(phone, text) {
    const { TWILIO_ACCOUNT_SID: sid, TWILIO_AUTH_TOKEN: token, TWILIO_FROM: from } = process.env;
    if (sid && token && from) {
        const to = phone.startsWith('+') ? phone : `+91${phone}`;
        await axios.post(
            `https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`,
            new URLSearchParams({ To: to, From: from, Body: text }),
            { auth: { username: sid, password: token }, timeout: 10000 }
        );
        return 'sms';
    }
    if (process.env.NODE_ENV === 'production') {
        throw new Error('SMS provider not configured');
    }
    console.log(`[DEV SMS] to ${phone}: ${text}`);
    return 'console';
}

module.exports = { sendSms };
