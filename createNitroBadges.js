const { createCanvas } = require('canvas');
const fs = require('fs');

// Create Nitro badge images matching the subscription tiers
async function createNitroBadges() {
    const badges = [
        { level: 1, name: 'Bronze', color: '#CD7F32', duration: '1 Month' },
        { level: 2, name: 'Silver', color: '#C0C0C0', duration: '3 Months' },
        { level: 3, name: 'Gold', color: '#FFD700', duration: '6 Months' },
        { level: 4, name: 'Platinum', color: '#E5E4E2', duration: '1 Year'},
        { level: 5, name: 'Diamond', color: '#B9F2FF', duration: '2 Years'},
        { level: 6, name: 'Emerald', color: '#50C878', duration: '3 Year' },
        { level: 8, name: 'Opal', color: '#A8C3BC', duration: '6 Years' }
    ];

    for (const badge of badges) {
        await createExactNitroBadge(badge);
    }
}
// --- Helper: Calculate Next Nitro Level ---
function getNextNitroLevelInfo(currentDays) {
    const levels = [
        { level: 1, days: 30, name: 'Bronze' },
        { level: 2, days: 90, name: 'Silver' },
        { level: 3, days: 180, name: 'Gold' },
        { level: 4, days: 365, name: 'Platinum' },
        { level: 5, days: 730, name: 'Diamond' },
        { level: 6, days: 1095, name: 'Emerald' },
        { level: 7, days: 1825, name: 'Ruby' },
        { level: 8, days: 2190, name: 'Opal' }
    ];

    // Find the next level
    for (const lvl of levels) {
        if (currentDays < lvl.days) {
            return {
                nextLevelName: lvl.name,
                nextLevel: lvl.level,
                daysRemaining: lvl.days - currentDays,
                daysRequired: lvl.days
            };
        }
    }
    return null; // Already max level
}
// --- Helper: Create Modern Nitro Progress Card ---
async function createModernNitroProgressCard(nitroData, nextInfo) {
    const { createCanvas, loadImage, registerFont } = require('canvas');
    const fs = require('fs');

    // Canvas Setup (800x300 px - Sleek horizontal card)
    const width = 800;
    const height = 300;
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');

    // 1. Background (Dark Gradient)
    const grad = ctx.createLinearGradient(0, 0, width, height);
    grad.addColorStop(0, '#23272A'); // Darker Discord
    grad.addColorStop(1, '#2C2F33'); // Lighter Discord
    ctx.fillStyle = grad;
    
    // Rounded corners for background
    ctx.beginPath();
    ctx.roundRect(0, 0, width, height, 20);
    ctx.fill();

    // 2. Add Glow/Accent based on Nitro status
    ctx.shadowBlur = 40;
    ctx.shadowColor = nitroData.hasNitro ? '#F47FFF' : '#72767D'; // Pink for Nitro, Grey for none
    ctx.strokeStyle = nitroData.hasNitro ? '#F47FFF' : '#72767D';
    ctx.lineWidth = 4;
    ctx.stroke(); // Border stroke
    ctx.shadowBlur = 0; // Reset shadow

    // 3. Draw Current Badge Image
    // Map levels to file names based on your upload list
    const badgeFiles = {
        1: 'Nitro1.png', 2: 'Nitro2.png', 3: 'Nitro3.png', 
        4: 'Nitro4.png', 5: 'Nitro5.png', 6: 'Nitro6.png', 
        7: 'Nitro7.png', 8: 'Nitro8.png' // Or Legendary_6Years.png
    };

    const currentLevel = nitroData.nitroBadgeLevel || 0;
    const fileName = badgeFiles[currentLevel];
    
    let badgeLoaded = false;
    if (currentLevel > 0 && fileName && fs.existsSync(fileName)) {
        try {
            const badgeImg = await loadImage(fileName);
            // Draw badge on the left
            ctx.drawImage(badgeImg, 50, 50, 200, 200); 
            badgeLoaded = true;
        } catch (e) { console.error("Error loading badge img", e); }
    }

    if (!badgeLoaded) {
        // Fallback circle if image missing
        ctx.fillStyle = '#202225';
        ctx.beginPath();
        ctx.arc(150, 150, 80, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#FFFFFF';
        ctx.font = 'bold 80px Arial';
        ctx.textAlign = 'center';
        ctx.fillText('?', 150, 180);
    }

    // 4. Draw Text Info
    ctx.textAlign = 'left';
    
    // Title (User Tag)
    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 36px Arial';
    ctx.fillText(nitroData.user.tag, 280, 80);

    // Current Status
    ctx.fillStyle = '#B9BBBE';
    ctx.font = '24px Arial';
    const statusText = nitroData.hasNitro 
        ? `Current: ${nitroData.badgeName}` 
        : 'Not Subscribed';
    ctx.fillText(statusText, 280, 120);

    // 5. Draw Progress Bar
    const barX = 280;
    const barY = 180;
    const barW = 450;
    const barH = 30;

    // Bar Background
    ctx.fillStyle = '#40444B';
    ctx.beginPath();
    ctx.roundRect(barX, barY, barW, barH, 15);
    ctx.fill();

    if (nitroData.hasNitro && nextInfo) {
        // Calculate percentage to next level
        // Formula: (CurrentDays - PreviousLevelDays) / (NextLevelDays - PreviousLevelDays)
        // Simplified visual approximation:
        let percentage = 0;
        if (currentLevel < 8) {
            const prevDays = getRequiredDaysForLevel(currentLevel); // You defined this earlier
            const targetDays = nextInfo.daysRequired;
            const totalSpan = targetDays - prevDays;
            const currentProgress = nitroData.subscriptionDays - prevDays;
            percentage = Math.max(0.05, Math.min(1, currentProgress / totalSpan));
        } else {
            percentage = 1; // Max level
        }

        // Bar Fill (Gradient)
        const barGrad = ctx.createLinearGradient(barX, 0, barX + barW, 0);
        barGrad.addColorStop(0, '#5865F2'); // Blurple
        barGrad.addColorStop(1, '#F47FFF'); // Nitro Pink

        ctx.fillStyle = barGrad;
        ctx.beginPath();
        ctx.roundRect(barX, barY, barW * percentage, barH, 15);
        ctx.fill();

        // Progress Text below bar
        ctx.fillStyle = '#F47FFF'; // Pink text
        ctx.font = 'bold 20px Arial';
        ctx.fillText(`${nitroData.subscriptionDays} Days`, barX, barY + 60);

        ctx.fillStyle = '#B9BBBE';
        ctx.textAlign = 'right';
        ctx.fillText(`Goal: ${nextInfo.daysRequired} Days`, barX + barW, barY + 60);
    } else if (nitroData.hasNitro && currentLevel >= 8) {
        // Max Level Display
        ctx.fillStyle = '#F47FFF';
        ctx.beginPath();
        ctx.roundRect(barX, barY, barW, barH, 15);
        ctx.fill();
        ctx.fillText("MAX LEVEL REACHED", barX, barY + 60);
    }

    return canvas.toBuffer('image/png');
}

// Ensure this helper exists or is copied from your previous code
function getRequiredDaysForLevel(level) {
    const req = { 0:0, 1:30, 2:90, 3:180, 4:365, 5:730, 6:1095, 7:1825, 8:2190 };
    return req[level] || 0;
}
async function createExactNitroBadge(badge) {
    const canvas = createCanvas(300, 400);
    const ctx = canvas.getContext('2d');

    // Background - Dark theme like Discord
    const gradient = ctx.createLinearGradient(0, 0, 300, 400);
    gradient.addColorStop(0, '#2C2F33');
    gradient.addColorStop(1, '#23272A');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 300, 400);

    // Badge circle
    const centerX = 150;
    const centerY = 120;
    const radius = 60;

    // Badge glow effect
    const glow = ctx.createRadialGradient(centerX, centerY, radius, centerX, centerY, radius + 20);
    glow.addColorStop(0, badge.color + '80');
    glow.addColorStop(1, badge.color + '00');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(centerX, centerY, radius + 20, 0, Math.PI * 2);
    ctx.fill();

    // Main badge circle
    const badgeGradient = ctx.createRadialGradient(centerX - 20, centerY - 20, 0, centerX, centerY, radius);
    badgeGradient.addColorStop(0, '#FFFFFF');
    badgeGradient.addColorStop(0.3, badge.color);
    badgeGradient.addColorStop(1, '#000000');
    
    ctx.fillStyle = badgeGradient;
    ctx.beginPath();
    ctx.arc(centerX, centerY, radius, 0, Math.PI * 2);
    ctx.fill();

    // Badge border
    ctx.strokeStyle = badge.color;
    ctx.lineWidth = 4;
    ctx.stroke();

    // Badge name in center
    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 24px Arial';
    ctx.textAlign = 'center';
    ctx.fillText(badge.name, centerX, centerY + 8);

    // Level text below badge
    ctx.fillStyle = badge.color;
    ctx.font = 'bold 20px Arial';
    ctx.fillText(`Level ${badge.level}`, centerX, centerY + 40);

    // Duration
    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 28px Arial';
    ctx.fillText(badge.duration, centerX, 220);

    // Price


    // Features list
    ctx.fillStyle = '#B9BBBE';
    ctx.font = '14px Arial';
    ctx.textAlign = 'left';
    
    const features = getNitroFeatures(badge.level);
    features.forEach((feature, index) => {
        ctx.fillText(`✓ ${feature}`, 50, 290 + (index * 25));
    });

    // Border around entire card
    ctx.strokeStyle = badge.color;
    ctx.lineWidth = 3;
    ctx.strokeRect(5, 5, 290, 390);

    // Save image
    const buffer = canvas.toBuffer('image/png');
    fs.writeFileSync(`Nitro${badge.level}.png`, buffer);
    console.log(`✅ Created ${badge.name} badge: Nitro${badge.level}.png`);
}

function getNitroFeatures(level) {
    const allFeatures = {
        1: ['Animated Avatar', 'Custom Emoji', '100MB Uploads'],
        2: ['HD Streaming', 'Custom Status', 'Server Boost'],
        3: ['Profile Banner', 'Global Custom Emoji', 'Higher Quality Screen Share'],
        4: ['Avatar Decorations', 'Profile Theme', '200 Emoji Slots'],
        5: ['Advanced Server Boost', 'Priority Support', 'Exclusive Badges'],
        6: ['Elite Profile Frame', 'Custom Profile Effects', 'Early Access Features'],
        7: ['Ruby Member Status', 'All Previous Features', 'VIP Support'],
        8: ['Ultimate All Features', 'Lifetime Updates', 'Founder Status']
    };
    return allFeatures[level] || allFeatures[1];
}

// Create the badges
createNitroBadges().then(() => {
    console.log('🎉 All Nitro badge images created!');
});