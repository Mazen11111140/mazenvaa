// clusterBot.js - Improved error handling
const { fork } = require('child_process');
const path = require('path');

class BotCluster {
  constructor() {
    this.processes = [];
    this.restartAttempts = new Map();
    this.maxRestartAttempts = 5;
    this.startBots();
  }

  startBots() {
    console.log('🚀 Starting Discord Bot Cluster...\n');

    // Start Main Bot
    console.log('📊 Starting Main Bot...');
    const mainBot = this.createBotProcess('main');
    this.processes.push(mainBot);

    // Start Instance Bot
    console.log('🤖 Starting Instance Bot...');
    const instanceBot = this.createBotProcess('instance');
    this.processes.push(instanceBot);

    console.log('\n✅ Both bots started successfully!');
    console.log('Press Ctrl+C to stop both bots.\n');
  }

  createBotProcess(botType) {
    const botPath = botType === 'main' ? 'mainBot.js' : 'instanceBot.js';
    const bot = fork(path.join(__dirname, botPath));
    
    // Handle messages from child processes
    bot.on('message', (message) => {
      console.log(`📊 ${botType === 'main' ? 'Main' : 'Instance'} Bot: ${message}`);
    });

    // Handle process exits
    bot.on('exit', (code, signal) => {
      console.log(`❌ ${botType === 'main' ? 'Main' : 'Instance'} Bot exited with code ${code} and signal ${signal}`);
      
      const attempts = this.restartAttempts.get(botType) || 0;
      
      if (code !== 0 && attempts < this.maxRestartAttempts) {
        console.log(`🔄 Restarting ${botType === 'main' ? 'Main' : 'Instance'} Bot... (Attempt ${attempts + 1}/${this.maxRestartAttempts})`);
        this.restartAttempts.set(botType, attempts + 1);
        
        setTimeout(() => {
          const newBot = this.createBotProcess(botType);
          // Replace the old process
          const index = this.processes.findIndex(p => p === bot);
          if (index !== -1) {
            this.processes[index] = newBot;
          }
        }, 5000);
      } else if (attempts >= this.maxRestartAttempts) {
        console.log(`❌ Max restart attempts reached for ${botType} bot. Giving up.`);
      }
    });

    // Handle process errors
    bot.on('error', (error) => {
      console.error(`❌ ${botType === 'main' ? 'Main' : 'Instance'} Bot error:`, error);
    });

    return bot;
  }

  shutdown() {
    console.log('\n🛑 Shutting down bot cluster...');
    this.processes.forEach(proc => {
      if (!proc.killed) {
        proc.kill('SIGINT');
      }
    });
    
    setTimeout(() => {
      console.log('✅ Bot cluster shutdown complete.');
      process.exit(0);
    }, 3000);
  }
}

// Start the cluster
const cluster = new BotCluster();

// Handle graceful shutdown
process.on('SIGINT', () => {
  console.log('\n🛑 Received SIGINT signal...');
  cluster.shutdown();
});

process.on('SIGTERM', () => {
  console.log('\n🛑 Received SIGTERM signal...');
  cluster.shutdown();
});

// Handle uncaught exceptions
process.on('uncaughtException', (error) => {
  console.error('❌ Uncaught Exception:', error);
});

process.on('unhandledRejection', (reason, promise) => {
  console.error('❌ Unhandled Rejection at:', promise, 'reason:', reason);
});