/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        gatsby: {
          gold: "#D4AF37",
          black: "#0A0A0A",
          cream: "#F5F5DC",
          creamDark: "#E6E6D5",
          artDeco: "#8B0000",
        },
      },
      fontFamily: {
        artdeco: ["Playfair Display", "serif"],
        sans: ["Montserrat", "sans-serif"],
      },
      animation: {
        "pulse-gold": "pulse-gold 2s infinite",
      },
      keyframes: {
        "pulse-gold": {
          "0%, 100%": { opacity: "1", transform: "scale(1)" },
          "50%": { opacity: "0.7", transform: "scale(1.05)" },
        },
      },
    },
  },
  plugins: [],
}
