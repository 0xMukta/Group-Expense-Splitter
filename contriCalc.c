/* Program to calculate the contribution of persons in a group spending
   Useful when multiple people spend money and then want to calculate how much
   everyone sends to whom. Popularly known as debt settlement problem.
   Author: Muktadi */

#include <math.h>
#include <stdio.h>

// ASCII Escape Sequences
#define CLR_RESET "\033[0m"
#define CLR_CYAN "\033[1;36m"
#define CLR_GREEN "\033[1;32m"
#define CLR_YELLOW "\033[1;33m"
#define CLR_BLUE "\033[1;34m"

// Structure holding name, totalPaid, netBal
struct Person {
  char name[30];
  float totalPaid;
  float netBal;
};

// Function to sort the entry in list by descending order of netBal
void sortData(struct Person list[], int n) {
  struct Person temp;
  int swapped;

  for (int i = 0; i < n - 1; i++) {
    swapped = 0;
    for (int j = 0; j < n - i - 1; j++) {
      if (list[j].netBal < list[j + 1].netBal) {
        temp = list[j];
        list[j] = list[j + 1];
        list[j + 1] = temp;
        swapped = 1;
      }
    }
    if (!swapped)
      break;
  }
}

void printSummaryTable(struct Person list[], int n) {
  printf("\n%sPerson contribution summary before settlement:%s\n", CLR_YELLOW,
         CLR_RESET);
  printf("%-15s %-12s %-12s\n", "Person", "Total Paid", "Net Balance");
  printf("---------------------------------------------\n");

  for (int i = 0; i < n; i++) {
    printf("%-15s %-12.2f %-12.2f\n", list[i].name, list[i].totalPaid,
           list[i].netBal);
  }
}

// Helper function to settle the debt
// n is number of items in list
// firstCall flag tells if the function call is from main or recursive call
void showSettlement(struct Person list[], int n, int firstCall) {
  // 1. Sort data to get the max creditor and max debtor
  sortData(list, n);

  // 2. Check Base case: If both are 0, everyone is settled
  if (fabs(list[0].netBal) < 0.01 && fabs(list[n - 1].netBal) < 0.01) {
    if (firstCall)
      printf("No transaction is needed. All the debts are already settled "
             "between all.\n");
    return;
  }

  // 3. Calculate transaction amount (min. of abs value of netBal of max
  // creditor and debtor)
  /// and perform the transaction
  float amount = (list[0].netBal > -list[n - 1].netBal) ? -list[n - 1].netBal
                                                        : list[0].netBal;

  list[0].netBal -= amount;
  list[n - 1].netBal += amount;
  printf("'%s' pays %.2f to '%s'\n", list[n - 1].name, amount, list[0].name);

  // 4. Recursive call to settle remaining balances
  showSettlement(list, n, 0);
}

int main() {
  printf("%sThis program calculates the debt settlement transactions in a "
         "group spending.%s\n\n",
         CLR_CYAN, CLR_RESET);

  int n;
  float grandTotal = 0.0;

  printf("Enter the number of persons in the group: ");
  scanf("%d", &n);

  struct Person list[n];

  // Take spending input
  for (int i = 0; i < n; i++) {
    printf("\nEnter the name of person '%d' (without any space): ", i + 1);
    scanf("%s", list[i].name);

    printf("Enter the total amount '%s' paid: ", list[i].name);
    scanf("%f", &list[i].totalPaid);

    grandTotal += list[i].totalPaid;
  }

  // Calculate net balance for each
  for (int i = 0; i < n; i++)
    list[i].netBal = list[i].totalPaid - (grandTotal / n);

  printSummaryTable(list, n);

  printf("\n%sTotal expense: %.2f%s\n", CLR_BLUE, grandTotal, CLR_RESET);
  printf("%sContribution per person: %.2f%s\n", CLR_BLUE, grandTotal / n,
         CLR_RESET);

  printf("\n%sSettlement Plan:%s\n-----------------\n", CLR_GREEN, CLR_RESET);
  showSettlement(list, n, 1);

  return 0;
}
