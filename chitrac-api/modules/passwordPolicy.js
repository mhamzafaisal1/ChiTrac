const minimumLength = 6;
const maximumLength = 64;

function isValidPasswordLength(password) {
  return typeof password === 'string' && password.length >= minimumLength && password.length <= maximumLength;
}

function passwordLengthError() {
  return `Password must be between ${minimumLength} and ${maximumLength} characters`;
}

module.exports = { isValidPasswordLength, passwordLengthError };
