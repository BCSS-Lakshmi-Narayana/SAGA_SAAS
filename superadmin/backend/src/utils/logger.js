const fs = require('fs');
const path = require('path');

const logFilePath = path.join(__dirname, '../../error.log');

const logger = {
  error: (context, error) => {
    const timestamp = new Date().toISOString();
    const errorMessage = error instanceof Error ? error.stack || error.message : error;
    const logLine = `[${timestamp}] [ERROR] [${context}] ${errorMessage}\n`;
    
    // Append to file
    fs.appendFile(logFilePath, logLine, (err) => {
      if (err) {
        console.error('Failed to write to log file:', err);
      }
    });
  }
};

module.exports = logger;
