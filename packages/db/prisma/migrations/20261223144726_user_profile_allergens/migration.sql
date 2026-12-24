-- AlterTable
ALTER TABLE "user_profiles" ADD COLUMN     "allergens" "Allergen"[] DEFAULT ARRAY[]::"Allergen"[];
