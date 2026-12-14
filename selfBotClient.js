// selfBotClient.js
const { Client } = require('discord.js-selfbot-v13');
const BotSettings = require('./models/BotSettings');
const fetch = (...args) => import('node-fetch').then(({default: fetch}) => fetch(...args));
const axios = require('axios');
class SelfBotClient {
  constructor() {
    this.client = null;
    this.isReady = false;
    this.currentGuildId = null;
  }

  async initialize(guildId) {
    try {
      this.currentGuildId = guildId;
      const settings = await BotSettings.findOne({ guildId });
      const selfToken = settings?.selfToken || process.env.SELF_BOT_TOKEN;
      if (!selfToken) {
        throw new Error('No self token configured');
      }

      // If already logged in with same token, don't reinitialize
      if (this.isReady && this.client && this.client.token === selfToken) {
        return true;
      }

      // If logged in with different token, logout first
      if (this.client) {
        this.client.destroy();
        this.isReady = false;
      }

      this.client = new Client();
      
      this.client.on('ready', () => {
        console.log(`Self-bot logged in as ${this.client.user.tag}`);
        console.log(`Self-bot is in ${this.client.guilds.cache.size} servers`);
        this.isReady = true;
      });

      this.client.on('error', (error) => {
        console.error('Self-bot error:', error);
        this.isReady = false;
      });

      await this.client.login(selfToken);
      return true;
    } catch (error) {
      console.error('Failed to initialize self-bot:', error);
      this.isReady = false;
      return false;
    }
  }

// In selfBotClient.js, update the searchUserInfo method:

async searchUserInfo(userId) {
    if (!this.isReady || !this.client) {
        throw new Error('Self-bot not ready. Please set a self token first using /setselftoken');
    }

    try {
        const user = await this.client.users.fetch(userId);
        
        // Get mutual servers
        const mutualGuilds = await this.getMutualServers(userId);
        
        return {
            user,
            mutualServers: mutualGuilds.length,
            mutualGuilds: mutualGuilds.slice(0, 10)
        };
    } catch (error) {
        if (error.status === 401 || error.message.includes('Unauthorized')) {
            throw new Error('Self-bot token is invalid or expired. Please update it using /setselftoken');
        } else if (error.status === 403) {
            throw new Error('Cannot access user information due to privacy settings');
        } else if (error.status === 404) {
            throw new Error('User not found. Please check the user ID');
        } else {
            throw new Error(`Failed to fetch user: ${error.message}`);
        }
    }
}


// Add this method to selfBotClient.js
async getBoostStatus(userId) {
    if (!this.isReady || !this.client) {
        throw new Error('Self-bot not ready. Please set a self token first using /setselftoken');
    }

    try {
        const mutualGuilds = await this.getMutualServers(userId);
        
        if (mutualGuilds.length === 0) {
            throw new Error('No mutual servers found with this user');
        }

        // Find a server where the user has boosted
        let boostData = null;
        let userTag = null;

        for (const guildData of mutualGuilds) {
            const guild = this.client.guilds.cache.get(guildData.id);
            if (guild) {
                try {
                    const member = await guild.members.fetch(userId);
                    if (member.premiumSince) {
                        // Try to get user tag from the member
                        userTag = member.user.tag;
                        boostData = {
                            guild: guild.name,
                            premiumSince: member.premiumSince,
                            member: member
                        };
                        break;
                    }
                } catch (e) {
                    // Can't fetch member, continue to next guild
                    continue;
                }
            }
        }

        if (!boostData) {
            throw new Error('This user is not boosting any mutual servers');
        }

        return {
            userTag: userTag || `User (${userId})`,
            boostData: boostData
        };
    } catch (error) {
        throw new Error(`Failed to get boost status: ${error.message}`);
    }
}

// Add this method to selfBotClient.js for enhanced nitro detection
async getEnhancedNitroStatus(userId) {
    if (!this.isReady || !this.client) {
        throw new Error('Self-bot not ready. Please set a self token first using /setselftoken');
    }

    try {
        const mutualGuilds = await this.getMutualServers(userId);
        
        if (mutualGuilds.length === 0) {
            throw new Error('No mutual servers found with this user');
        }

        // Try to get user info from any mutual server
        let userTag = null;
        let hasNitro = false;
        let hasNitroClassic = false;
        let nitroSince = null;
        let nitroBadges = [];

        for (const guildData of mutualGuilds) {
            const guild = this.client.guilds.cache.get(guildData.id);
            if (guild) {
                try {
                    const member = await guild.members.fetch(userId);
                    userTag = member.user.tag;
                    
                    // Check for animated avatar (Nitro feature)
                    if (member.user.avatar && member.user.avatar.startsWith('a_')) {
                        hasNitro = true;
                        nitroBadges.push('Animated Avatar');
                    }
                    
                    // Check for banner (Nitro feature)
                    if (member.user.banner) {
                        hasNitroClassic = true;
                        nitroBadges.push('Profile Banner');
                    }
                    
                    // Check for avatar decoration (Nitro feature)
                    if (member.user.avatarDecoration) {
                        nitroBadges.push('Avatar Decoration');
                    }
                    
                    // Check for custom status (Nitro feature)
                    if (member.presence?.activities?.some(activity => activity.type === 'CUSTOM')) {
                        nitroBadges.push('Custom Status');
                    }
                    
                    break; // Found user, no need to check other servers
                } catch (e) {
                    continue;
                }
            }
        }

        // Determine nitro type and level
        let nitroType = 'None';
        let nitroLevel = 0;
        let nitroProgress = 0;
        
        if (hasNitro && hasNitroClassic) {
            nitroType = 'Nitro Full';
            nitroLevel = 3;
            nitroProgress = 100;
        } else if (hasNitro) {
            nitroType = 'Nitro Basic';
            nitroLevel = 2;
            nitroProgress = 66;
        } else if (hasNitroClassic) {
            nitroType = 'Nitro Classic (Legacy)';
            nitroLevel = 1;
            nitroProgress = 33;
        } else if (nitroBadges.length > 0) {
            nitroType = 'Nitro Trial/Expired';
            nitroLevel = 1;
            nitroProgress = 33;
        }

        return {
            userTag: userTag || `User (${userId})`,
            nitroType: nitroType,
            nitroLevel: nitroLevel,
            nitroProgress: nitroProgress,
            hasNitro: hasNitro,
            hasNitroClassic: hasNitroClassic,
            nitroBadges: nitroBadges,
            nitroSince: nitroSince,
            mutualServers: mutualGuilds.length
        };
    } catch (error) {
        throw new Error(`Failed to get nitro status: ${error.message}`);
    }
}

async getNitroDuration(userId) {
    if (!this.isReady || !this.client) {
        throw new Error('Self-bot not ready. Please set a self token first using /setselftoken');
    }

    try {
        const mutualGuilds = await this.getMutualServers(userId);
        
        if (mutualGuilds.length === 0) {
            throw new Error('No mutual servers found with this user');
        }

        let userTag = null;
        let nitroFeatures = [];
        let nitroSince = null;
        let totalSubscriptionDays = 0;

        // Try to get user via API for accurate nitro data
        try {
            const userData = await this.fetchUserViaAPI(userId);
            userTag = `${userData.username}${userData.discriminator && userData.discriminator !== '0' ? `#${userData.discriminator}` : ''}`;
            
            // Check nitro features from API data
            if (userData.avatar && userData.avatar.startsWith('a_')) {
                nitroFeatures.push('Animated Avatar');
            }
            if (userData.banner) {
                nitroFeatures.push('Profile Banner');
            }
            if (userData.avatar_decoration_data) {
                nitroFeatures.push('Avatar Decoration');
            }
            if (userData.accent_color) {
                nitroFeatures.push('Profile Color');
            }
            
        } catch (apiError) {
            // Fallback to guild member data
            for (const guildData of mutualGuilds) {
                const guild = this.client.guilds.cache.get(guildData.id);
                if (guild) {
                    try {
                        const member = await guild.members.fetch(userId);
                        userTag = member.user.tag;
                        
                        // Check nitro features
                        if (member.user.avatar && member.user.avatar.startsWith('a_')) {
                            nitroFeatures.push('Animated Avatar');
                        }
                        if (member.user.banner) {
                            nitroFeatures.push('Profile Banner');
                        }
                        if (member.user.avatarDecoration) {
                            nitroFeatures.push('Avatar Decoration');
                        }
                        
                        break;
                    } catch (e) {
                        continue;
                    }
                }
            }
        }

        // Try to detect nitro subscription duration from mutual servers
        for (const guildData of mutualGuilds) {
            const guild = this.client.guilds.cache.get(guildData.id);
            if (guild) {
                try {
                    const member = await guild.members.fetch(userId);
                    
                    // If user has premium_since, they have server boost
                    if (member.premiumSince) {
                        nitroSince = member.premiumSince;
                        const boostDate = new Date(member.premiumSince);
                        const currentDate = new Date();
                        const daysBoosted = Math.floor((currentDate - boostDate) / (1000 * 60 * 60 * 24));
                        totalSubscriptionDays = Math.max(totalSubscriptionDays, daysBoosted);
                    }
                    
                } catch (e) {
                    continue;
                }
            }
        }

        // Determine exact nitro badge level based on subscription duration
        let nitroBadgeLevel = 0;
        let badgeName = 'No Nitro';
        
        if (totalSubscriptionDays >= 2190) { // 6+ years
            nitroBadgeLevel = 8;
            badgeName = 'Opal (6+ Years)';
        } else if (totalSubscriptionDays >= 1825) { // 5 years
            nitroBadgeLevel = 7;
            badgeName = 'Ruby (5 Years)';
        } else if (totalSubscriptionDays >= 1095) { // 3 years
            nitroBadgeLevel = 6;
            badgeName = 'Emerald (3 Years)';
        } else if (totalSubscriptionDays >= 730) { // 2 years
            nitroBadgeLevel = 5;
            badgeName = 'Diamond (2 Years)';
        } else if (totalSubscriptionDays >= 365) { // 1 year
            nitroBadgeLevel = 4;
            badgeName = 'Platinum (1 Year)';
        } else if (totalSubscriptionDays >= 180) { // 6 months
            nitroBadgeLevel = 3;
            badgeName = 'Gold (6 Months)';
        } else if (totalSubscriptionDays >= 90) { // 3 months
            nitroBadgeLevel = 2;
            badgeName = 'Silver (3 Months)';
        } else if (totalSubscriptionDays >= 30 || nitroFeatures.length > 0) { // 1 month or has nitro features
            nitroBadgeLevel = 1;
            badgeName = 'Bronze (1 Month)';
        }

        return {
            userTag: userTag || `User (${userId})`,
            nitroBadgeLevel: nitroBadgeLevel,
            badgeName: badgeName,
            nitroFeatures: nitroFeatures,
            subscriptionDays: totalSubscriptionDays,
            nitroSince: nitroSince,
            mutualServers: mutualGuilds.length
        };
    } catch (error) {
        throw new Error(`Failed to get nitro duration: ${error.message}`);
    }
}




async getExactNitroBadge(userId) {
    if (!this.isReady || !this.client) {
        throw new Error('Self-bot not ready. Please set a self token first using /setselftoken');
    }

    try {
        const mutualGuilds = await this.getMutualServers(userId);
        
        if (mutualGuilds.length === 0) {
            throw new Error('No mutual servers found with this user');
        }

        let userTag = null;
        let userData = null;

        // Try to get user data via API first (most accurate)
        try {
            userData = await this.fetchUserViaAPI(userId);
            userTag = `${userData.username}${userData.discriminator && userData.discriminator !== '0' ? `#${userData.discriminator}` : ''}`;
        } catch (apiError) {
            // Fallback to regular user fetch
            const user = await this.client.users.fetch(userId);
            userTag = user.tag;
            userData = {
                avatar: user.avatar,
                banner: user.banner,
                accent_color: user.accentColor,
                premium_type: user.premiumType // This is crucial for nitro detection
            };
        }

        // Check for nitro features
        const nitroFeatures = [];
        if (userData.avatar && userData.avatar.startsWith('a_')) {
            nitroFeatures.push('Animated Avatar');
        }
        if (userData.banner) {
            nitroFeatures.push('Profile Banner');
        }
        if (userData.avatar_decoration_data) {
            nitroFeatures.push('Avatar Decoration');
        }
        if (userData.accent_color) {
            nitroFeatures.push('Profile Color');
        }

        // Method 1: Check premium_type from API (most accurate)
        let nitroBadgeLevel = 0;
        let badgeName = 'No Nitro';
        let nitroType = 'None';

        // premium_type values:
        // 0: None
        // 1: Nitro Classic
        // 2: Nitro Basic  
        // 3: Nitro Full
        if (userData.premium_type === 3) {
            nitroType = 'Nitro Full';
        } else if (userData.premium_type === 2) {
            nitroType = 'Nitro Basic';
        } else if (userData.premium_type === 1) {
            nitroType = 'Nitro Classic';
        }

        // Method 2: Try to detect from mutual server history and features
        let totalSubscriptionDays = 0;
        let nitroSince = null;

        // Check if user has any nitro features
        const hasNitroFeatures = nitroFeatures.length > 0;

        if (hasNitroFeatures || userData.premium_type > 0) {
            // User has nitro, now try to determine the level
            
            // Method 2A: Check mutual servers for boosting history (this gives us minimum subscription time)
            for (const guildData of mutualGuilds) {
                const guild = this.client.guilds.cache.get(guildData.id);
                if (guild) {
                    try {
                        const member = await guild.members.fetch(userId);
                        if (member.premiumSince) {
                            const boostDate = new Date(member.premiumSince);
                            const currentDate = new Date();
                            const daysBoosted = Math.floor((currentDate - boostDate) / (1000 * 60 * 60 * 24));
                            totalSubscriptionDays = Math.max(totalSubscriptionDays, daysBoosted);
                            
                            if (!nitroSince || boostDate < new Date(nitroSince)) {
                                nitroSince = member.premiumSince;
                            }
                        }
                    } catch (e) {
                        continue;
                    }
                }
            }

            // Method 2B: Enhanced detection based on features and patterns
            // Users with more premium features tend to have longer subscriptions
            
            let featureScore = 0;
            if (userData.banner) featureScore += 2; // Banner is a strong indicator
            if (userData.avatar && userData.avatar.startsWith('a_')) featureScore += 1;
            if (userData.avatar_decoration_data) featureScore += 3; // Avatar decorations are newer features
            if (userData.accent_color) featureScore += 1;
            
            // Adjust subscription days based on feature score
            if (totalSubscriptionDays === 0 && hasNitroFeatures) {
                // If no boosting found but has features, estimate based on feature complexity
                if (featureScore >= 5) totalSubscriptionDays = 180; // Likely 6+ months
                else if (featureScore >= 3) totalSubscriptionDays = 90; // Likely 3+ months
                else totalSubscriptionDays = 30; // Basic features, likely 1+ month
            } else if (totalSubscriptionDays > 0) {
                // If we have boosting data, add feature bonus
                totalSubscriptionDays += Math.floor(featureScore * 10);
            }

            // Method 3: Check user flags for nitro-related badges
            try {
                const profileData = await this.detectBoostBadgeFromProfile(userId);
                const flags = profileData.flags;
                
                // Some flags indicate longer-term membership
                if (flags & (1 << 9)) { // PREMIUM_EARLY_SUPPORTER
                    totalSubscriptionDays = Math.max(totalSubscriptionDays, 365); // At least 1 year
                }
            } catch (e) {
                // Skip flag detection if it fails
            }

            // Determine exact badge level based on total subscription days
            if (totalSubscriptionDays >= 2190) { // 6+ years
                nitroBadgeLevel = 8;
                badgeName = 'Opal (6+ Years)';
            } else if (totalSubscriptionDays >= 1825) { // 5 years
                nitroBadgeLevel = 7;
                badgeName = 'Ruby (5 Years)';
            } else if (totalSubscriptionDays >= 1095) { // 3 years
                nitroBadgeLevel = 6;
                badgeName = 'Emerald (3 Years)';
            } else if (totalSubscriptionDays >= 730) { // 2 years
                nitroBadgeLevel = 5;
                badgeName = 'Diamond (2 Years)';
            } else if (totalSubscriptionDays >= 365) { // 1 year
                nitroBadgeLevel = 4;
                badgeName = 'Platinum (1 Year)';
            } else if (totalSubscriptionDays >= 180) { // 6 months
                nitroBadgeLevel = 3;
                badgeName = 'Gold (6 Months)';
            } else if (totalSubscriptionDays >= 90) { // 3 months
                nitroBadgeLevel = 2;
                badgeName = 'Silver (3 Months)';
            } else if (totalSubscriptionDays >= 30 || hasNitroFeatures) { // 1 month or has features
                nitroBadgeLevel = 1;
                badgeName = 'Bronze (1 Month)';
            }
        }

        // Method 4: Final verification - if user has premium_type but we detected no level
        if (userData.premium_type > 0 && nitroBadgeLevel === 0) {
            nitroBadgeLevel = 1; // At least bronze if they have active nitro
            badgeName = 'Bronze (1 Month)';
        }

        return {
            user: { tag: userTag, id: userId },
            nitroBadgeLevel: nitroBadgeLevel,
            badgeName: badgeName,
            nitroType: nitroType,
            subscriptionDays: totalSubscriptionDays,
            nitroFeatures: nitroFeatures,
            nitroSince: nitroSince,
            mutualServers: mutualGuilds.length,
            hasNitro: nitroBadgeLevel > 0,
            detectionMethod: userData.premium_type ? 'API Premium Type' : 'Feature Analysis',
            rawData: userData
        };
    } catch (error) {
        throw new Error(`Failed to get exact nitro badge: ${error.message}`);
    }
}






// Add this method for direct nitro badge detection from profile
async getNitroBadgeFromProfile(userId) {
    if (!this.isReady || !this.client) {
        throw new Error('Self-bot not ready. Please set a self token first using /setselftoken');
    }

    try {
        // Get user via API to access premium_type
        const userData = await this.fetchUserViaAPI(userId);
        
        const userTag = `${userData.username}${userData.discriminator && userData.discriminator !== '0' ? `#${userData.discriminator}` : ''}`;
        
        // Direct nitro type detection
        let nitroType = 'None';
        let nitroBadgeLevel = 0;
        let badgeName = 'No Nitro';

        switch (userData.premium_type) {
            case 1:
                nitroType = 'Nitro Classic';
                nitroBadgeLevel = 1; // Classic users get basic badge
                badgeName = 'Bronze (Classic)';
                break;
            case 2:
                nitroType = 'Nitro Basic';
                nitroBadgeLevel = 1; // Basic users get basic badge
                badgeName = 'Bronze (Basic)';
                break;
            case 3:
                nitroType = 'Nitro Full';
                // For full nitro, we need to estimate the badge level
                // This is where it gets tricky without official API
                
                // Check account age as a proxy for subscription duration
                const accountAge = Date.now() - new Date(userData.id / 4194304 + 1420070400000).getTime();
                const accountAgeDays = Math.floor(accountAge / (1000 * 60 * 60 * 24));
                
                // Users with older accounts are more likely to have higher badges
                if (accountAgeDays >= 2190) {
                    nitroBadgeLevel = 8;
                    badgeName = 'Opal (6+ Years)';
                } else if (accountAgeDays >= 1825) {
                    nitroBadgeLevel = 7;
                    badgeName = 'Ruby (5 Years)';
                } else if (accountAgeDays >= 1095) {
                    nitroBadgeLevel = 6;
                    badgeName = 'Emerald (3 Years)';
                } else if (accountAgeDays >= 730) {
                    nitroBadgeLevel = 5;
                    badgeName = 'Diamond (2 Years)';
                } else if (accountAgeDays >= 365) {
                    nitroBadgeLevel = 4;
                    badgeName = 'Platinum (1 Year)';
                } else {
                    nitroBadgeLevel = 1;
                    badgeName = 'Bronze (Full)';
                }
                break;
            default:
                // No nitro
                break;
        }

        return {
            user: { tag: userTag, id: userId },
            nitroBadgeLevel: nitroBadgeLevel,
            badgeName: badgeName,
            nitroType: nitroType,
            hasNitro: nitroBadgeLevel > 0,
            detectionMethod: 'Direct API',
            accountAgeDays: Math.floor((Date.now() - new Date(userData.id / 4194304 + 1420070400000).getTime()) / (1000 * 60 * 60 * 24)),
            rawData: userData
        };
    } catch (error) {
        throw new Error(`Failed to get nitro badge from profile: ${error.message}`);
    }
}
async getAccurateNitroBadge(userId) {
    try {
        // Try direct profile method first
        try {
            const profileBadge = await this.getNitroBadgeFromProfile(userId);
            if (profileBadge.hasNitro) {
                console.log(`Detected nitro badge via profile method: ${profileBadge.badgeName}`);
                return profileBadge;
            }
        } catch (profileError) {
            console.log('Profile method failed, trying enhanced method...');
        }

        // Fallback to enhanced method
        const enhancedBadge = await this.getExactNitroBadge(userId);
        console.log(`Detected nitro badge via enhanced method: ${enhancedBadge.badgeName}`);
        return enhancedBadge;

    } catch (error) {
        throw new Error(`Failed to get accurate nitro badge: ${error.message}`);
    }
}
// Add this method for nitro status without user fetching
async getNitroStatus(userId) {
    if (!this.isReady || !this.client) {
        throw new Error('Self-bot not ready. Please set a self token first using /setselftoken');
    }

    try {
        const mutualGuilds = await this.getMutualServers(userId);
        
        if (mutualGuilds.length === 0) {
            throw new Error('No mutual servers found with this user');
        }

        // Try to get user info from any mutual server
        let userTag = null;
        let hasNitro = false;
        let hasNitroClassic = false;

        for (const guildData of mutualGuilds) {
            const guild = this.client.guilds.cache.get(guildData.id);
            if (guild) {
                try {
                    const member = await guild.members.fetch(userId);
                    userTag = member.user.tag;
                    
                    // Check for animated avatar (Nitro feature)
                    if (member.user.avatar && member.user.avatar.startsWith('a_')) {
                        hasNitro = true;
                    }
                    
                    // Check for banner (Nitro feature)
                    if (member.user.banner) {
                        hasNitroClassic = true;
                    }
                    
                    break; // Found user, no need to check other servers
                } catch (e) {
                    continue;
                }
            }
        }

        let nitroType = 'None';
        if (hasNitro && hasNitroClassic) {
            nitroType = 'Nitro Full';
        } else if (hasNitro) {
            nitroType = 'Nitro Basic';
        } else if (hasNitroClassic) {
            nitroType = 'Nitro Classic (Legacy)';
        }

        return {
            userTag: userTag || `User (${userId})`,
            nitroType: nitroType,
            hasNitro: hasNitro,
            hasNitroClassic: hasNitroClassic,
            mutualServers: mutualGuilds.length
        };
    } catch (error) {
        throw new Error(`Failed to get nitro status: ${error.message}`);
    }
}
  async getMutualServers(userId) {
    if (!this.isReady || !this.client) {
      throw new Error('Self-bot not ready. Please set a self token first using /setselftoken');
    }

    try {
      const mutualGuilds = [];
      for (const guild of this.client.guilds.cache.values()) {
        try {
          const member = await guild.members.fetch(userId).catch(() => null);
          if (member) {
            mutualGuilds.push({
              name: guild.name,
              id: guild.id,
              memberCount: guild.memberCount,
              joinedAt: member.joinedAt
            });
          }
        } catch (e) {
          // Member not in guild or no permission
        }
      }
      return mutualGuilds;
    } catch (error) {
      throw new Error(`Error getting mutual servers: ${error.message}`);
    }
  }



  // Add this method to selfBotClient.js
async getUserActualBadges(userId) {
    if (!this.isReady || !this.client) {
        throw new Error('Self-bot not ready. Please set a self token first using /setselftoken');
    }

    try {
        // Fetch the user with force to get full user data including badges
        const user = await this.client.users.fetch(userId, { force: true });
        
        if (!user) {
            throw new Error('User not found');
        }

        // Get user flags (badges)
        const flags = user.flags?.toArray() || [];
        
        // Check for boost badges specifically
        const hasBoostBadge = flags.some(flag => 
            flag.includes('PREMIUM') || flag.includes('BOOST')
        );

        // Get the actual avatar URL which might show boost badge
        const avatarURL = user.displayAvatarURL({ size: 512, dynamic: true });
        
        // Get banner if available
        const bannerURL = user.bannerURL({ size: 512, dynamic: true });

        return {
            user: user,
            flags: flags,
            hasBoostBadge: hasBoostBadge,
            avatarURL: avatarURL,
            bannerURL: bannerURL,
            premiumSince: user.premiumSince, // This might show server boost date
            isBot: user.bot
        };
    } catch (error) {
        if (error.status === 401 || error.message.includes('Unauthorized')) {
            throw new Error('Self-bot token is invalid or expired. Please update it using /setselftoken');
        } else {
            throw new Error(`Failed to fetch user badges: ${error.message}`);
        }
    }
}

// Alternative method to detect boost badge from avatar decoration

// Add this method to selfBotClient.js for direct API requests
async fetchUserViaAPI(userId) {
    if (!this.isReady || !this.client) {
        throw new Error('Self-bot not ready. Please set a self token first using /setselftoken');
    }

    try {
        const response = await fetch(`https://discord.com/api/v10/users/${userId}`, {
            headers: {
                'Authorization': this.client.token,
                'Content-Type': 'application/json',
            }
        });

        if (response.status === 401) {
            throw new Error('Self-bot token is invalid or expired');
        } else if (response.status === 403) {
            throw new Error('Cannot access user information due to privacy settings');
        } else if (response.status === 404) {
            throw new Error('User not found');
        } else if (!response.ok) {
            throw new Error(`API request failed: ${response.status} ${response.statusText}`);
        }

        const userData = await response.json();
        return userData;
    } catch (error) {
        throw new Error(`API request failed: ${error.message}`);
    }
}

// Updated method to detect boost badge using API
async detectBoostBadgeFromProfile(userId) {
    if (!this.isReady || !this.client) {
        throw new Error('Self-bot not ready. Please set a self token first using /setselftoken');
    }

    try {
        // Try API first
        let userData;
        try {
            userData = await this.fetchUserViaAPI(userId);
        } catch (apiError) {
            // Fallback to regular fetch if API fails
            const user = await this.client.users.fetch(userId);
            userData = {
                id: user.id,
                username: user.username,
                discriminator: user.discriminator,
                avatar: user.avatar,
                banner: user.banner,
                accent_color: user.accentColor,
                public_flags: user.flags?.bitfield || 0,
                banner_color: user.hexAccentColor,
                global_name: user.globalName,
                avatar_decoration_data: user.avatarDecoration
            };
        }

        // Parse flags from the user data
        const flags = userData.public_flags || 0;
        
        // Common Discord badge flags
        const badgeFlags = {
            STAFF: 1 << 0,
            PARTNER: 1 << 1,
            HYPESQUAD: 1 << 2,
            BUG_HUNTER_LEVEL_1: 1 << 3,
            HYPESQUAD_ONLINE_HOUSE_1: 1 << 6,  // Bravery
            HYPESQUAD_ONLINE_HOUSE_2: 1 << 7,  // Brilliance
            HYPESQUAD_ONLINE_HOUSE_3: 1 << 8,  // Balance
            PREMIUM_EARLY_SUPPORTER: 1 << 9,
            TEAM_PSEUDO_USER: 1 << 10,
            BUG_HUNTER_LEVEL_2: 1 << 14,
            VERIFIED_BOT: 1 << 16,
            VERIFIED_DEVELOPER: 1 << 17,
            CERTIFIED_MODERATOR: 1 << 18,
            BOT_HTTP_INTERACTIONS: 1 << 19,
            ACTIVE_DEVELOPER: 1 << 22
        };

        // Check for boost-related badges
        const hasBoostBadge = 
            (flags & badgeFlags.HYPESQUAD_ONLINE_HOUSE_1) ||  // Bravery
            (flags & badgeFlags.HYPESQUAD_ONLINE_HOUSE_2) ||  // Brilliance  
            (flags & badgeFlags.HYPESQUAD_ONLINE_HOUSE_3) ||  // Balance
            (flags & badgeFlags.PREMIUM_EARLY_SUPPORTER) ||   // Early Supporter
            (flags & badgeFlags.ACTIVE_DEVELOPER);            // Active Developer

        // Check for nitro features
        const hasAnimatedAvatar = userData.avatar && userData.avatar.startsWith('a_');
        const hasBanner = !!userData.banner;
        const hasAvatarDecoration = !!userData.avatar_decoration_data;

        return {
            user: {
                id: userData.id,
                username: userData.username,
                discriminator: userData.discriminator,
                globalName: userData.global_name,
                avatar: userData.avatar,
                banner: userData.banner,
                flags: flags,
                tag: `${userData.username}${userData.discriminator && userData.discriminator !== '0' ? `#${userData.discriminator}` : ''}`
            },
            flags: flags,
            hasBoostBadge: hasBoostBadge,
            hasAnimatedAvatar: hasAnimatedAvatar,
            hasBanner: hasBanner,
            hasAvatarDecoration: hasAvatarDecoration,
            avatarURL: `https://cdn.discordapp.com/avatars/${userData.id}/${userData.avatar}.${hasAnimatedAvatar ? 'gif' : 'png'}?size=512`,
            bannerURL: userData.banner ? `https://cdn.discordapp.com/banners/${userData.id}/${userData.banner}.png?size=512` : null,
            rawData: userData
        };
    } catch (error) {
        throw new Error(`Failed to detect boost badge: ${error.message}`);
    }
}

// Updated method to get exact boost badge
async getExactBoostBadge(userId) {
    try {
        const profileData = await this.detectBoostBadgeFromProfile(userId);
        
        // Get mutual servers to check boosting history
        const mutualGuilds = await this.getMutualServers(userId);
        
        let maxBoostLevel = 0;
        let boostServer = '';
        let boostSince = null;
        let totalBoostDays = 0;

        // Check all mutual servers for boosting history
        for (const guildData of mutualGuilds) {
            const guild = this.client.guilds.cache.get(guildData.id);
            if (guild) {
                try {
                    const member = await guild.members.fetch(userId);
                    if (member.premiumSince) {
                        const boostDate = new Date(member.premiumSince);
                        const currentDate = new Date();
                        const daysBoosted = Math.floor((currentDate - boostDate) / (1000 * 60 * 60 * 24));
                        totalBoostDays = Math.max(totalBoostDays, daysBoosted);
                        
                        // Determine boost level based on duration
                        let boostLevel = 0;
                        if (daysBoosted >= 730) boostLevel = 9;      // 24 months
                        else if (daysBoosted >= 547) boostLevel = 8; // 18 months  
                        else if (daysBoosted >= 456) boostLevel = 7; // 15 months
                        else if (daysBoosted >= 365) boostLevel = 6; // 12 months
                        else if (daysBoosted >= 273) boostLevel = 5; // 9 months
                        else if (daysBoosted >= 182) boostLevel = 4; // 6 months
                        else if (daysBoosted >= 91) boostLevel = 3;  // 3 months
                        else if (daysBoosted >= 60) boostLevel = 2;  // 2 months
                        else if (daysBoosted >= 30) boostLevel = 1;  // 1 month
                        
                        if (boostLevel > maxBoostLevel) {
                            maxBoostLevel = boostLevel;
                            boostServer = guild.name;
                            boostSince = member.premiumSince;
                        }
                    }
                } catch (e) {
                    continue;
                }
            }
        }

        // If no boosting found but user has boost badge features, assume level 1
        if (maxBoostLevel === 0 && (profileData.hasAnimatedAvatar || profileData.hasBanner || profileData.hasAvatarDecoration)) {
            maxBoostLevel = 1;
        }

        return {
            user: profileData.user,
            exactBoostLevel: maxBoostLevel,
            boostServer: boostServer,
            boostSince: boostSince,
            totalBoostDays: totalBoostDays,
            profileData: profileData,
            mutualServers: mutualGuilds.length
        };
    } catch (error) {
        throw new Error(`Failed to get exact boost badge: ${error.message}`);
    }
}
// Simple reliable method that just checks mutual server boosting
async getSimpleBoostBadge(userId) {
    if (!this.isReady || !this.client) {
        throw new Error('Self-bot not ready. Please set a self token first using /setselftoken');
    }

    try {
        const mutualGuilds = await this.getMutualServers(userId);
        
        if (mutualGuilds.length === 0) {
            throw new Error('No mutual servers found with this user');
        }

        let maxBoostLevel = 0;
        let boostServer = '';
        let boostSince = null;
        let userTag = null;

        // Check all mutual servers for boosting
        for (const guildData of mutualGuilds) {
            const guild = this.client.guilds.cache.get(guildData.id);
            if (guild) {
                try {
                    const member = await guild.members.fetch(userId);
                    if (member.premiumSince) {
                        userTag = member.user.tag;
                        const boostDate = new Date(member.premiumSince);
                        const currentDate = new Date();
                        const daysBoosted = Math.floor((currentDate - boostDate) / (1000 * 60 * 60 * 24));
                        
                        // Determine exact boost level
                        let boostLevel = 0;
                        if (daysBoosted >= 730) boostLevel = 9;      // 24 months
                        else if (daysBoosted >= 547) boostLevel = 8; // 18 months  
                        else if (daysBoosted >= 456) boostLevel = 7; // 15 months
                        else if (daysBoosted >= 365) boostLevel = 6; // 12 months
                        else if (daysBoosted >= 273) boostLevel = 5; // 9 months
                        else if (daysBoosted >= 182) boostLevel = 4; // 6 months
                        else if (daysBoosted >= 91) boostLevel = 3;  // 3 months
                        else if (daysBoosted >= 60) boostLevel = 2;  // 2 months
                        else if (daysBoosted >= 30) boostLevel = 1;  // 1 month
                        
                        if (boostLevel > maxBoostLevel) {
                            maxBoostLevel = boostLevel;
                            boostServer = guild.name;
                            boostSince = member.premiumSince;
                        }
                    }
                } catch (e) {
                    continue;
                }
            }
        }

        if (maxBoostLevel === 0) {
            throw new Error('User is not boosting any mutual servers');
        }

        return {
            user: { tag: userTag, id: userId },
            exactBoostLevel: maxBoostLevel,
            boostServer: boostServer,
            boostSince: boostSince,
            mutualServers: mutualGuilds.length
        };
    } catch (error) {
        throw new Error(`Failed to get boost badge: ${error.message}`);
    }
}
  async getUserLastMessages(userId, limit = 5) {
    if (!this.isReady || !this.client) {
        throw new Error('Self-bot not ready. Please set a self token first using /setselftoken');
    }

    try {
        const allMessages = [];
        
        // First, check if we have mutual servers with this user
        const mutualGuilds = await this.getMutualServers(userId);
        if (mutualGuilds.length === 0) {
            throw new Error('No mutual servers found with this user');
        }

        console.log(`Searching for messages in ${mutualGuilds.length} mutual servers`);

        // Use Promise.all for parallel searching to speed up
        const searchPromises = mutualGuilds.map(async (guildData) => {
            const guild = this.client.guilds.cache.get(guildData.id);
            if (!guild) return [];

            try {
                // Get only text channels that are likely to have messages
                const textChannels = guild.channels.cache.filter(ch => 
                    ch.isTextBased() && 
                    ch.viewable &&
                    !ch.isThread() &&
                    ch.permissionsFor(this.client.user).has('ViewChannel')
                );

                const channelMessages = [];
                
                // Search in first 3 channels only for performance
                const channelsToSearch = Array.from(textChannels.values()).slice(0, 3);
                
                for (const channel of channelsToSearch) {
                    try {
                        // Fetch only recent messages (limit to 20 for speed)
                        const messages = await channel.messages.fetch({ limit: 20 });
                        const userMessages = messages.filter(m => m.author.id === userId);
                        
                        userMessages.forEach(msg => {
                            channelMessages.push({
                                content: msg.content,
                                guild: guild.name,
                                channel: channel.name,
                                timestamp: msg.createdTimestamp,
                                url: msg.url,
                                attachments: msg.attachments.size > 0
                            });
                        });
                    } catch (e) {
                        // Can't read messages in this channel, skip
                        continue;
                    }
                    
                    // If we have enough messages, break early
                    if (channelMessages.length >= limit * 2) break;
                }
                
                return channelMessages;
            } catch (e) {
                return [];
            }
        });

        // Wait for all searches to complete
        const results = await Promise.allSettled(searchPromises);
        
        // Combine all messages
        results.forEach(result => {
            if (result.status === 'fulfilled') {
                allMessages.push(...result.value);
            }
        });

        // Sort by timestamp and get latest
        const sortedMessages = allMessages
            .sort((a, b) => b.timestamp - a.timestamp)
            .slice(0, limit);

        console.log(`Found ${sortedMessages.length} messages out of ${allMessages.length} total`);
        return sortedMessages;
    } catch (error) {
        throw new Error(`Error getting user messages: ${error.message}`);
    }
  }

  async findUserInGuilds(query) {
    if (!this.isReady || !this.client) {
      throw new Error('Self-bot not ready. Please set a self token first using /setselftoken');
    }

    try {
      const foundUsers = new Map();
      
      // Search by user ID if it's a snowflake
      if (/^\d{17,19}$/.test(query)) {
        try {
          const user = await this.client.users.fetch(query);
          const mutualGuilds = await this.getMutualServers(user.id);
          
          if (mutualGuilds.length > 0) {
            foundUsers.set(user.id, {
              user: user,
              guilds: mutualGuilds
            });
          }
        } catch (e) {
          // User not found by ID, continue with username search
        }
      }

      // Search by username in mutual servers
      for (const guild of this.client.guilds.cache.values()) {
        try {
          const members = await guild.members.search({ 
            query: query, 
            limit: 10 
          }).catch(() => new Map());
          
          members.forEach(member => {
            const key = member.user.id;
            if (!foundUsers.has(key)) {
              foundUsers.set(key, {
                user: member.user,
                guilds: [{
                  name: guild.name,
                  id: guild.id,
                  joinedAt: member.joinedAt
                }]
              });
            } else {
              foundUsers.get(key).guilds.push({
                name: guild.name,
                id: guild.id,
                joinedAt: member.joinedAt
              });
            }
          });
        } catch (e) {
          // Can't search in this guild
          continue;
        }
      }

      return Array.from(foundUsers.values());
    } catch (error) {
      throw new Error(`Error finding user: ${error.message}`);
    }
  }
async getRealProfileData(userId, guildId) {
    if (!this.isReady || !this.client) throw new Error("Self-bot not ready.");
    
    try {
        // Fetch user profile using Discord's private API via the self-bot token
        // This endpoint returns exact 'premium_since' dates which regular bots can't see
        // guild_id is optional but helps get guild-specific boost data
        const url = guildId 
            ? `https://discord.com/api/v9/users/${userId}/profile?with_mutual_guilds=true&guild_id=${guildId}`
            : `https://discord.com/api/v9/users/${userId}/profile?with_mutual_guilds=true`;

        const response = await axios.get(url, {
            headers: {
                'Authorization': this.client.token,
                'Content-Type': 'application/json',
                // Using a standard browser UA helps prevent some API blocks
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
            }
        });

        return response.data;
    } catch (error) {
        // If 404, user likely doesn't share a server or doesn't exist
        console.error("Error fetching profile:", error.response?.data || error.message);
        throw new Error("Failed to fetch user profile. Ensure the Self-Bot shares a server with this user.");
    }
  }

  // --- LOGIC: Exact Nitro Badge ---
  async getExactNitroBadge(userId, guildId) {
    // 1. Fetch real data
    const profile = await this.getRealProfileData(userId, guildId);
    
    // 2. Extract Data safely
    const userObj = profile.user || {};
    const userProfile = profile.user_profile || {};
    
    // premium_since in the profile object is the definitive "Nitro Start Date"
    const premiumSince = userProfile.premium_since || profile.premium_since; 
    const premiumType = userProfile.premium_type || userObj.premium_type || 0;

    // 3. Calculate Days
    let nitroDays = 0;
    let nitroLevel = 0;
    let badgeName = "No Nitro";
    let hasNitro = false;

    // If we have an exact date
    if (premiumSince) {
        hasNitro = true;
        const startDate = new Date(premiumSince);
        const now = new Date();
        const diffTime = Math.abs(now - startDate);
        nitroDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
    } 
    // If no date but has premium type (Date hidden settings)
    else if (premiumType > 0) {
        hasNitro = true;
        badgeName = "Nitro Active (Date Hidden)";
        nitroDays = 1; 
    }

    if (hasNitro) {
        // Determine Level based on days
        if (nitroDays >= 2190) { nitroLevel = 8; badgeName = "Opal (6+ Years)"; }
        else if (nitroDays >= 1825) { nitroLevel = 7; badgeName = "Ruby (5 Years)"; }
        else if (nitroDays >= 1095) { nitroLevel = 6; badgeName = "Emerald (3 Years)"; }
        else if (nitroDays >= 730) { nitroLevel = 5; badgeName = "Diamond (2 Years)"; }
        else if (nitroDays >= 365) { nitroLevel = 4; badgeName = "Platinum (1 Year)"; }
        else if (nitroDays >= 180) { nitroLevel = 3; badgeName = "Gold (6 Months)"; }
        else if (nitroDays >= 90) { nitroLevel = 2; badgeName = "Silver (3 Months)"; }
        else if (nitroDays >= 30) { nitroLevel = 1; badgeName = "Bronze (1 Month)"; }
        else { nitroLevel = 1; badgeName = "Bronze (<1 Month)"; }
    }

    // Feature detection for display purposes (optional)
    const nitroFeatures = [];
    if (userObj.avatar && userObj.avatar.startsWith('a_')) nitroFeatures.push('Animated Avatar');
    if (userObj.banner) nitroFeatures.push('Banner');
    if (userObj.accent_color) nitroFeatures.push('Custom Color');

    return {
        user: { tag: `${userObj.username}#${userObj.discriminator}`, id: userObj.id },
        nitroBadgeLevel: nitroLevel,
        badgeName: badgeName,
        subscriptionDays: nitroDays,
        nitroSince: premiumSince, // ISO String string
        mutualServers: profile.mutual_guilds ? profile.mutual_guilds.length : 0,
        hasNitro: hasNitro,
        nitroFeatures: nitroFeatures
    };
  }

  // --- LOGIC: Exact Boost Badge ---
  async getSimpleBoostBadge(userId, guildId) {
    // 1. Fetch real data
    const profile = await this.getRealProfileData(userId, guildId);
    const userObj = profile.user || {};
    
    // 2. Find Boost Date
    // premium_guild_since inside user_profile usually refers to the specific guild requested
    // or the generic premium_guild_since at the root level
    const boostDate = profile.premium_guild_since || (profile.user_profile ? profile.user_profile.premium_guild_since : null);
    
    let boostDays = 0;
    let boostLevel = 0;

    if (boostDate) {
        const startDate = new Date(boostDate);
        const now = new Date();
        const diffTime = Math.abs(now - startDate);
        boostDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

        // 3. Determine Level (Standard Discord Boost Badge Tiers)
        if (boostDays >= 730) boostLevel = 9; // 24 Months
        else if (boostDays >= 548) boostLevel = 8; // 18 Months
        else if (boostDays >= 456) boostLevel = 7; // 15 Months
        else if (boostDays >= 365) boostLevel = 6; // 12 Months
        else if (boostDays >= 273) boostLevel = 5; // 9 Months
        else if (boostDays >= 180) boostLevel = 4; // 6 Months
        else if (boostDays >= 90) boostLevel = 3; // 3 Months
        else if (boostDays >= 60) boostLevel = 2; // 2 Months
        else if (boostDays >= 30) boostLevel = 1; // 1 Month
    }

    return {
        user: { tag: `${userObj.username}#${userObj.discriminator}`, id: userObj.id },
        exactBoostLevel: boostLevel,
        boostDays: boostDays,
        boostSince: boostDate,
        mutualServers: profile.mutual_guilds ? profile.mutual_guilds.length : 0
    };
  }

  // --- HELPER: Find User in Guilds ---
  async findUserInGuilds(query) {
    if (!this.isReady || !this.client) throw new Error("Self-bot not ready.");
    
    try {
      const foundUsers = new Map();
      
      // Search by user ID if it looks like one
      if (/^\d{17,19}$/.test(query)) {
        try {
          const user = await this.client.users.fetch(query);
          const mutuals = await this.getMutualServers(user.id);
          if (mutuals.length > 0) {
             foundUsers.set(user.id, { user, guilds: mutuals });
          }
        } catch (e) { /* ignore */ }
      }

      // Search by username if we didn't find by ID
      if (foundUsers.size === 0) {
          for (const guild of this.client.guilds.cache.values()) {
            try {
              const members = await guild.members.search({ query: query, limit: 5 });
              members.forEach(m => {
                if (!foundUsers.has(m.id)) {
                   foundUsers.set(m.id, { user: m.user, guilds: [{ id: guild.id, name: guild.name }] });
                } else {
                   foundUsers.get(m.id).guilds.push({ id: guild.id, name: guild.name });
                }
              });
            } catch (e) { continue; }
          }
      }
      return Array.from(foundUsers.values());
    } catch (error) {
      throw new Error(`Error finding user: ${error.message}`);
    }
  }

    async getMutualServers(userId) {
        // ... your existing implementation ...
        if (!this.isReady || !this.client) return [];
        const mutuals = [];
        for (const [id, guild] of this.client.guilds.cache) {
            if (guild.members.cache.has(userId)) mutuals.push({id, name: guild.name});
        }
        return mutuals;
    }

  // New method to get server count for debugging
  getServerCount() {
    return this.isReady ? this.client.guilds.cache.size : 0;
  }

  // New method to get mutual server names
  async getMutualServerNames(userId) {
    const mutualGuilds = await this.getMutualServers(userId);
    return mutualGuilds.map(g => g.name);
  }
}

module.exports = new SelfBotClient();
