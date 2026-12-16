// Connect your Iranian SMS provider here (Kavenegar, Ghasedak, ...).
async function sendOtp(phone, code) {
  if (process.env.NODE_ENV !== 'production') {
    console.log(`[DEV] OTP for ${phone}: ${code}`);
    return;
  }
  throw new Error('SMS provider is not configured. Edit src/services/sms.js');
}
module.exports = { sendOtp };
